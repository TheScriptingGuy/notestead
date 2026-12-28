// The headless supervisor (ADR-0003): configuration → health endpoint → SyncStrategy. It owns one CLI profile and
// runs the CLI only as its direct children. Every log line passes the Redactor (ADR-0008).
import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Server } from 'node:http';
import { CliRunner } from './cliRunner.ts';
import { ConfigError, loadConfig } from './config.ts';
import type { SupervisorConfig } from './config.ts';
import type { ResourceProbe, SearchProbe } from './dataApiProbes.ts';
import { emptyCliTmpDir, prepareCliTmpDir } from './cliTmp.ts';
import { prepareSnapshotsDir, snapshotAndRecord, snapshotPaths } from './profileSnapshot.ts';
import { createMcpServer } from 'notestead-mcp';
import { createSyncSeam } from './syncNow.ts';
import { statusBody } from './healthServer.ts';
import type { McpServerHandle } from 'notestead-mcp';
import { describeRefusal } from './apiQueue.ts';
import { createGateway, gatewayInFlightBudgetBytes } from './gateway.ts';
import { createInFlightBudget } from './gatewayBudget.ts';
import { startHealthServer } from './healthServer.ts';
import type { ProbeResult } from './probes.ts';
import { ephemeralPortWarning } from './portCheck.ts';
import { findInstalledCli } from './installedCli.ts';
import { Redactor } from './redact.ts';
import { StopTheWorldStrategy } from './stopTheWorldStrategy.ts';
import type { CliLike } from './stopTheWorldStrategy.ts';
import type { SyncStatus, SyncStrategy } from './syncStrategy.ts';
import { Triggers } from './triggers.ts';
import { checkSyncVersion } from './versionGuard.ts';

export const defaults = {
	profileDir: '/data/profile',
	healthHost: '0.0.0.0',
	healthPort: 8090,
	// api.port: the CLI binds it on 127.0.0.1 only (ADR-0006: unreachable from outside the container). 8091 lies outside
	// the default ephemeral range (32768-60999), so no client socket can be given it as source port (ADR-0003 A12).
	dataApiPort: 8091,
	sysctlDir: '/proc/sys/net/ipv4',
};

// sysexits(3), as the web entrypoint uses: 64 = bad configuration, 73 = cannot create the profile. 3 = the syncVersion guard
// refused (ADR-0003 A13 §1): the pin and the CLI ship inside the image, so the fix is a different image, not a setting.
export const exitCodes = { config: 64, cantCreate: 73, syncVersion: 3 };

// Where the guard looks by default, relative to this file; only known when it runs as CommonJS (Jest). The image's entry point
// passes both explicitly (bin/supervisor.ts), so under native ESM an option left out means "unknown" and the guard refuses.
const defaultPinFile = (): string | undefined => (typeof __dirname === 'string' ? join(__dirname, '..', '..', '..', 'upstream', 'joplin-version.json') : undefined);
const defaultMcpPackageJson = (): string | undefined => (typeof __dirname === 'string' ? join(__dirname, '..', '..', 'mcp', 'package.json') : undefined);
// The `version` of notestead-mcp's package.json, or why it can't be had (ADR-0006 R-M5-S1 §7: there is no fallback version).
const readPackageVersion = (path: string | undefined): { version: string } | { problem: string } => {
	const where = path ?? 'the notestead-mcp package.json (path unknown)';
	if (path === undefined) return { problem: `cannot read ${where}` };
	let version: unknown;
	try {
		version = (JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }).version;
	} catch (error) {
		return { problem: `cannot read a version from ${path} (${error instanceof SyntaxError ? 'not JSON' : (error as NodeJS.ErrnoException).code ?? 'unreadable'})` };
	}
	if (typeof version !== 'string' || version === '') return { problem: `${path} has no "version" (a non-empty string)` };
	return { version };
};
const isKnownTimeZone = (zone: string): boolean => {
	try {
		new Intl.DateTimeFormat('en', { timeZone: zone });
		return true;
	} catch {
		return false;
	}
};
const defaultCliPackageDir = (): string | undefined => {
	if (typeof __dirname !== 'string') return undefined;
	try {
		return findInstalledCli(join(__dirname, '..'), 'joplin').dir;
	} catch {
		return undefined;
	}
};

// ADR-0006: the container runs a reaping init as PID 1 (`podman run --init`, compose `init: true`). Without one the
// supervisor is PID 1 and CLI children it stopped are never reaped (zombies that hang the sync cycle, spike S3/S4).
// It says so once and carries on, since some runtimes provide an init in other ways.
export const pidOneWarning = 'warning: running as PID 1 without an init; start the container with --init (compose: init: true) so that stopped CLI children are reaped';

export interface SupervisorOptions {
	env: NodeJS.ProcessEnv;
	cliBinPath: string;
	nodePath?: string;
	secretsDir?: string;
	profileDir?: string;
	// The CLI children's TMPDIR (ADR-0003 A15 §4, A18 §2): default `cli-tmp` next to the profile, i.e. /data/cli-tmp in the image.
	cliTmpDir?: string;
	healthHost?: string;
	healthPort?: number;
	dataApiPort?: number;
	// Where the ephemeral-port sysctls are read from (default /proc/sys/net/ipv4); a seam for tests.
	sysctlDir?: string;
	// ADR-0003 A13 §1: `upstream/joplin-version.json` (its `syncVersion`) and the installed `joplin` package directory the guard
	// compares. Defaults: the repository's pin and the CLI installed for packages/headless (the image entry point passes both).
	pinFile?: string;
	cliPackageDir?: string;
	// ADR-0006 R-M5-S7 §12 (C-S7-1): the notestead-mcp package.json whose `version` the supervisor reads once at start and the HTTP MCP server reports. The image's entry point passes it; under CommonJS (Jest) it defaults to packages/mcp's own.
	mcpPackageJsonPath?: string;
	// This process's pid (default process.pid); 1 means no init runs in the container.
	pid?: number;
	// Seams for tests: a stand-in for the CLI runner, and the Data API readiness probe.
	cli?: CliLike;
	pingApi?: () => Promise<ProbeResult>;
	pingTarget?: (phase: 'before' | 'after') => Promise<ProbeResult>;
	// ADR-0003 A9 §2 and §1: how `searchReady` is confirmed and how a held file read looks at its resource (defaults: the
	// documented Data API routes).
	probeSearchIndex?: SearchProbe;
	probeResource?: ResourceProbe;
	// Raw output sink; lines are redacted before they get here.
	write: (line: string) => void;
	// Called once when the supervisor wants the process to end with `code`.
	exit: (code: number) => void;
}

export interface Supervisor {
	strategy: SyncStrategy;
	// The cycle scheduler (timer, write debounce, `sync_now`; 30 s spacing). `request('manual')` is `sync_now`.
	triggers: Triggers;
	health: Server;
	redactor: Redactor;
	// Resolves when the Data API is serving for the first time (or the supervisor is shutting down).
	started: Promise<void>;
	shutdown: (code?: number) => Promise<void>;
}

export const runSupervisor = async (options: SupervisorOptions): Promise<Supervisor | null> => {
	const redactor = new Redactor();
	const log = (line: string): void => options.write(`${new Date().toISOString()} ${redactor.redact(line)}`);
	if ((options.pid ?? process.pid) === 1) log(pidOneWarning);

	let config: SupervisorConfig;
	try {
		config = loadConfig(options.env, options.secretsDir);
	} catch (error) {
		if (!(error instanceof ConfigError)) throw error;
		log(`configuration error: ${error.message}`);
		options.exit(exitCodes.config);
		return null;
	}
	redactor.addSecret(config.syncPassword);
	redactor.addSecret(config.masterPassword);
	redactor.addSecret(config.gatewayToken);
	redactor.addSecret(config.mcpToken);

	// The syncVersion guard: after the configuration checks, before the profile, the health endpoint and any CLI child.
	const guard = checkSyncVersion({ pinFile: options.pinFile ?? defaultPinFile(), cliPackageDir: options.cliPackageDir ?? defaultCliPackageDir() });
	if (!guard.ok) {
		log(guard.line);
		options.exit(exitCodes.syncVersion);
		return null;
	}

	// R-M5-S1 §7 and addendum Q13: with MCP on, the version `initialize` reports comes from notestead-mcp's manifest; one that can't
	// be read means a broken image, so stop now, before the profile and any CLI child. With MCP off the manifest is never read.
	let mcpVersion = '';
	if (config.mcpEnabled) {
		const read = readPackageVersion(options.mcpPackageJsonPath ?? defaultMcpPackageJson());
		if ('problem' in read) {
			log(`${read.problem}; the MCP endpoint cannot report its version. Reinstall the image.`);
			options.exit(exitCodes.config);
			return null;
		}
		mcpVersion = read.version;
	}

	const profileDir = options.profileDir ?? defaults.profileDir;
	try {
		mkdirSync(profileDir, { recursive: true, mode: 0o700 });
		chmodSync(profileDir, 0o700);
	} catch (error) {
		log(`cannot create the CLI profile ${profileDir} (${(error as NodeJS.ErrnoException).code ?? (error as Error).message})`);
		options.exit(exitCodes.cantCreate);
		return null;
	}

	const cliTmpDir = options.cliTmpDir ?? join(dirname(profileDir), 'cli-tmp');
	const prepared = prepareCliTmpDir(cliTmpDir);
	if (!prepared.ok) {
		log(`cannot create the CLI temp directory ${cliTmpDir} (${prepared.reason})`);
		options.exit(exitCodes.cantCreate);
		return null;
	}
	// The snapshot directory (ADR-0005 R-S7 §5-§8): 0700, a real directory, `.partial-` leftovers removed.
	const snapshotsDir = snapshotPaths(profileDir).snapshotsDir;
	const snapshotsReady = prepareSnapshotsDir(snapshotsDir);
	if (!snapshotsReady.ok) {
		log(`cannot create the snapshot directory ${snapshotsDir} (${snapshotsReady.reason})`);
		options.exit(exitCodes.cantCreate);
		return null;
	}
	// Nothing runs yet: whatever an earlier run left is removed (every cycle does the same before a CLI child starts).
	const emptyCliTmp = (): void => emptyCliTmpDir(cliTmpDir, log);
	emptyCliTmp();

	const cli = options.cli ?? new CliRunner({ nodePath: options.nodePath ?? process.execPath, binPath: options.cliBinPath, profileDir, redactor, log, env: { ...options.env, TMPDIR: cliTmpDir } });
	let shuttingDown: Promise<void> | null = null;
	let health: Server | null = null;
	const shutdown = (code = 0): Promise<void> => {
		if (!shuttingDown) {
			shuttingDown = (async () => {
				log(`shutting down (exit ${code})`);
				triggers.stop();
				syncRef.seam?.release();
				await strategy.stop();
				await new Promise<void>(resolve => {
					if (!health) return resolve();
					health.close(() => resolve());
					health.closeAllConnections();
				});
				options.exit(code);
			})();
		}
		return shuttingDown;
	};
	const readSysctl = (name: string): string | undefined => {
		try {
			return readFileSync(join(options.sysctlDir ?? defaults.sysctlDir, name), 'utf8');
		} catch {
			return undefined;
		}
	};
	const portWarning = ephemeralPortWarning(options.dataApiPort ?? defaults.dataApiPort, readSysctl('ip_local_port_range'), readSysctl('ip_local_reserved_ports'));
	if (portWarning) log(portWarning);
	// Set below, once the strategy exists (the MCP server runs its calls through it).
	const mcpRef: { handle?: McpServerHandle } = {};
	const syncRef: { seam?: ReturnType<typeof createSyncSeam> } = {};
	const strategy = new StopTheWorldStrategy({
		cli,
		config,
		profileDir,
		dataApiPort: options.dataApiPort ?? defaults.dataApiPort,
		redactor,
		log,
		pingTarget: options.pingTarget,
		pingApi: options.pingApi,
		probeSearchIndex: options.probeSearchIndex,
		probeResource: options.probeResource,
		stallAfterMs: config.healthStallAfterS * 1000,
		onWrite: () => triggers.noteWrite(),
		beforeCli: emptyCliTmp,
		// ADR-0004 R-S2 §2: after each `server start`, the passthrough's list is asked for again (the queue holds it during a cycle).
		onAttempt: record => syncRef.seam?.onAttempt(record),
		onServerStarted: () => {
			if (config.mcpPassthrough) void mcpRef.handle?.captureUpstream();
		},
	});
	const triggers = new Triggers({ strategy, intervalMs: config.syncIntervalS * 1000, debounceMs: config.writeDebounceS * 1000 });

	const host = options.healthHost ?? defaults.healthHost;
	const port = options.healthPort ?? defaults.healthPort;
	// `nextSyncAt` while the strategy is idle is the scheduler's due time (A13 §3).
	const status = (): SyncStatus => {
		const current = strategy.status();
		if (current.nextSyncAt !== undefined) return current;
		const due = triggers.nextDueAt();
		return { ...current, nextSyncAt: due === null ? null : new Date(due).toISOString() };
	};
	// One budget for the bodies held in memory, shared by the gateway and the MCP endpoint (ADR-0004 R-M4 §6).
	const budget = createInFlightBudget(gatewayInFlightBudgetBytes);
	const syncSeam = createSyncSeam({
		triggers,
		status,
		body: () => statusBody(status(), { cliVersion: guard.cliVersion, syncVersion: guard.syncVersion }, Date.now(), config.healthStallAfterS * 1000),
		waitMaxMs: config.mcpSyncWaitMaxS * 1000,
	});
	syncRef.seam = syncSeam;
	const mcp = config.mcpEnabled ? createMcpServer({
		dataApi: (fn, o) => strategy.withApi(fn, o),
		config: { token: config.mcpToken, allowedOrigins: config.mcpAllowedOrigins, readOnly: config.mcpReadOnly, allowRemoteLinks: config.mcpAllowRemoteLinks, allowPermanentDelete: config.mcpAllowPermanentDelete, maxAttachmentBytes: config.mcpMaxAttachmentBytes, timezone: config.mcpTimezone, callsPerMinute: config.mcpRateLimitCalls, writesPerMinute: config.mcpRateLimitWrites },
		log,
		budget,
		passthrough: config.mcpPassthrough,
		serverVersion: mcpVersion,
		describeRefusal,
		sync: syncSeam.seam,
	}) : undefined;
	mcpRef.handle = mcp;
	health = await startHealthServer({
		host,
		port,
		status,
		info: { cliVersion: guard.cliVersion, syncVersion: guard.syncVersion },
		stallAfterMs: config.healthStallAfterS * 1000,
		gateway: config.gatewayEnabled ? createGateway({ token: config.gatewayToken, withApi: (fn, o) => strategy.withApi(fn, o), log, allowFileUrls: config.gatewayAllowFileUrls, budget }) : undefined,
		mcp: mcp ? (req, res) => mcp.handle(req, res) : undefined,
	});
	const address = health.address();
	log(`health endpoint on ${host}:${typeof address === 'object' && address ? address.port : port}; sync target ${config.serverUrl} as ${config.username}`);

	if (config.mcpEnabled) log(`timezone: ${config.mcpTimezone} (${config.mcpTimezoneFrom})`);
	// M5-AC19: the compose file passes TZ from .env. A value the runtime doesn't know leaves Node on UTC without a word, so say so once.
	const tz = options.env.TZ;
	if (tz !== undefined && tz !== '' && !isKnownTimeZone(tz)) log(`TZ "${tz}" is not a known time zone; using UTC`);
	log(config.mcpEnabled ? 'MCP endpoint on /mcp (bearer token from the mcp_token secret)' : 'MCP endpoint off (no mcp_token secret)');

	// R-S7 §5 steps 5-6: the snapshot (when the CLI's version changed), then the record, before the first CLI child. /healthz reads
	// `starting` meanwhile. A failure refuses the start (exit 73): the next start is the one-way migration the snapshot guards.
	const snapshot = await snapshotAndRecord({ profileDir, cliVersion: guard.cliVersion, env: options.env, log });
	if (!snapshot.ok) {
		log(snapshot.line);
		await shutdown(exitCodes.cantCreate);
		return null;
	}

	// The timer runs from the first success.
	const started = strategy.start().then(() => {
		if (strategy.status().lastSync) triggers.start();
	});
	return { strategy, triggers, health, redactor, started, shutdown };
};

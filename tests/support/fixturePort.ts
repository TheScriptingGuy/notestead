// M4-H2: a port for a child process to bind later (a fixture `joplin server start`, a supervisor's health port), picked so that
// nothing else on the host can take it between the pick and the bind (tests/unit/harness/fixture-port.test.ts).
// - Below the kernel's ephemeral range (/proc/sys/net/ipv4/ip_local_port_range): listen(0) and the source port of a connect() only
//   draw from that range, so another Jest worker's server or a loopback client's TIME_WAIT can never hold it (the host-side twin of
//   M3-F4, ADR-0003 A12).
// - In a block of its own per Jest worker (JEST_WORKER_ID), so parallel workers never pick the same port.
// - Checked bindable on 127.0.0.1 before it is returned; a taken candidate is skipped.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';

const blockSize = 200;
const floor = 20_000;

export const ephemeralRange = (): { low: number; high: number } => {
	const [low, high] = readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/).map(Number);
	return { low, high };
};

// Worker n (1-based) owns [floor + (n - 1) × blockSize, floor + n × blockSize - 1]. The block must end below the ephemeral range.
export const fixturePortBlock = (workerId: number): { low: number; high: number } => {
	const id = Number.isInteger(workerId) && workerId >= 1 ? workerId : 1;
	const low = floor + (id - 1) * blockSize;
	const high = low + blockSize - 1;
	const range = ephemeralRange();
	if (high >= range.low) throw new Error(`fixturePort: worker ${id}'s block ${low}-${high} reaches the ephemeral range (${range.low}-${range.high}); run fewer Jest workers or widen the gap`);
	return { low, high };
};

const bindable = (port: number): Promise<boolean> => new Promise(resolve => {
	const s = createServer();
	s.once('error', () => resolve(false));
	s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
});

// The next candidate in this worker's block. Each test file gets a fresh module, so a start that depends on the process id spreads
// consecutive files of one worker over the block.
let next = -1;

export const fixturePort = async (): Promise<number> => {
	const block = fixturePortBlock(Number(process.env.JEST_WORKER_ID ?? '1'));
	if (next < 0) next = process.pid % blockSize;
	for (let tries = 0; tries < blockSize; tries++) {
		const port = block.low + (next % blockSize);
		next++;
		if (await bindable(port)) return port;
	}
	throw new Error(`fixturePort: no free port in ${block.low}-${block.high}`);
};

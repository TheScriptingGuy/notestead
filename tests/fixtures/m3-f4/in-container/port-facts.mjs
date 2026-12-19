// M3-F4 port facts (docs/test-plans/M3-F4.md, f4-c01). Runs INSIDE the headless container under test. Prints one JSON line:
//   {"range":[lo,hi],"reserved":"<ip_local_reserved_ports>","listeners":[{family,address,port,inode,pids,argv}],"pings":{port:{status,text}}}
// listeners: every LISTEN socket of the container's network namespace with the pids holding its inode and the first such
// process's argv (`token=` values redacted; the CLI's argv carries none). pings: GET http://127.0.0.1:<port>/ping for each
// listener on 127.0.0.1 (the Data API answers the text `JoplinClipperServer`; nothing else is read).
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';

const hexPort = text => Number.parseInt(text.split(':')[1], 16);
const hexV4 = text => text.split(':')[0].match(/../g).reverse().map(b => Number.parseInt(b, 16)).join('.');
const owners = inode => {
	const out = [];
	for (const entry of readdirSync('/proc')) {
		if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
		let fds;
		try {
			fds = readdirSync(`/proc/${entry}/fd`);
		} catch {
			continue;
		}
		if (fds.some(fd => {
			try {
				return readlinkSync(`/proc/${entry}/fd/${fd}`) === `socket:[${inode}]`;
			} catch {
				return false;
			}
		})) out.push(Number(entry));
	}
	return out;
};
const argvOf = pid => {
	try {
		return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(a => a !== '').map(a => a.replace(/([?&]token=)[^&\s"']+/gi, '$1[REDACTED]'));
	} catch {
		return [];
	}
};
const listeners = [];
for (const [family, file] of [['tcp', '/proc/net/tcp'], ['tcp6', '/proc/net/tcp6']]) {
	let lines = [];
	try {
		lines = readFileSync(file, 'utf8').split('\n').slice(1).filter(Boolean).map(l => l.trim().split(/\s+/));
	} catch {
		// no IPv6 in this namespace
	}
	for (const f of lines) {
		if (f[3] !== '0A') continue;
		const pids = owners(f[9]);
		listeners.push({ family, address: family === 'tcp' ? hexV4(f[1]) : f[1].split(':')[0], port: hexPort(f[1]), inode: Number(f[9]), pids, argv: pids.length > 0 ? argvOf(pids[0]) : [] });
	}
}
const pings = {};
for (const l of listeners.filter(x => x.address === '127.0.0.1')) {
	try {
		const res = await fetch(`http://127.0.0.1:${l.port}/ping`, { signal: AbortSignal.timeout(5_000) });
		pings[l.port] = { status: res.status, text: (await res.text()).slice(0, 40) };
	} catch (error) {
		pings[l.port] = { error: error.cause?.code ?? error.name };
	}
}
process.stdout.write(`${JSON.stringify({
	range: readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/).map(Number),
	reserved: readFileSync('/proc/sys/net/ipv4/ip_local_reserved_ports', 'utf8').trim(),
	listeners, pings,
})}\n`);

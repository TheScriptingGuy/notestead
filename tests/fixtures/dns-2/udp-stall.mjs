// SPDX-License-Identifier: AGPL-3.0-or-later
// DNS-2 fault injection (docs/test-plans/DNS-2.md "Replan under ADR-0012", F-STALL): a UDP nameserver that forwards every query to the
// suite network's aardvark gateway (UPSTREAM) and relays the answer, and that can be told to go silent for a set time.
//   arming: a line on a control socket inside the container (127.0.0.1:5354), sent with `podman exec` (no published port):
//     arm <silenceMs> [client <ip>]     drop the queries of every client (or of one client address) for <silenceMs>
//   log (stdout): ready | armed <ms> <client|all> | drop <n> from <addr> | fwd <n> from <addr> | ans <n> | quiet-end
// Never an address or name of the user's own: only the test network's. Never retries and never answers late: a dropped query is gone.
import dgram from 'node:dgram';
import net from 'node:net';

const upstream = process.env.UPSTREAM;
if (!upstream) {
	console.error('stall error: UPSTREAM is not set');
	process.exit(1);
}

const out = line => process.stdout.write(`${line}\n`);
const server = dgram.createSocket('udp4');
let count = 0;
let silentUntil = 0;
let target = 'all';
let timer;

const silent = from => Date.now() < silentUntil && (target === 'all' || target === from);

server.on('message', (msg, rinfo) => {
	const n = ++count;
	const from = `${rinfo.address}:${rinfo.port}`;
	if (silent(rinfo.address)) {
		out(`drop ${n} from ${from}`);
		return;
	}
	out(`fwd ${n} from ${from}`);
	const up = dgram.createSocket('udp4');
	const close = setTimeout(() => up.close(), 5000);
	up.on('message', answer => {
		clearTimeout(close);
		out(`ans ${n}`);
		server.send(answer, rinfo.port, rinfo.address, () => up.close());
	});
	up.on('error', () => clearTimeout(close));
	up.send(msg, 53, upstream);
});
server.on('error', error => {
	console.error(`stall error: ${error.message}`);
	process.exit(1);
});

const control = net.createServer(socket => {
	let text = '';
	socket.on('data', chunk => {
		text += chunk.toString('utf8');
	});
	socket.on('end', () => {
		const m = /^arm (\d+)(?: client (\S+))?\s*$/.exec(text.trim());
		if (!m) {
			out(`bad-control ${JSON.stringify(text.trim().slice(0, 40))}`);
			return;
		}
		const ms = Number(m[1]);
		target = m[2] ?? 'all';
		silentUntil = Date.now() + ms;
		clearTimeout(timer);
		timer = setTimeout(() => out('quiet-end'), ms);
		out(`armed ${ms} ${target}`);
	});
});

server.bind(53, '0.0.0.0', () => control.listen(5354, '127.0.0.1', () => out('ready')));

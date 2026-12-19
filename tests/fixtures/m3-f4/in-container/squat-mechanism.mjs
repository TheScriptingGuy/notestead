// M3-F4 mechanism check (docs/test-plans/M3-F4.md, f4-k01). Runs in a bare Node container whose network namespace has a
// narrowed net.ipv4.ip_local_port_range (podman --sysctl), so the kernel's choice of a client port is known. It shows
// the two ways a client socket that never called bind() can take a port a server wants to listen on later:
//   argv[3] = self-connect: connect to 127.0.0.1:<port> while nothing listens there. If the kernel picks <port> as the
//     source port, TCP's simultaneous open connects the socket to itself; closed, it stays in TIME_WAIT for 60 s.
//   argv[3] = client-time-wait: a separate process fetches http://127.0.0.1:<healthPort>/healthz and exits (as the stack's
//     healthcheck does); its socket closes first and stays in TIME_WAIT on the source port.
// Then a server tries listen(<port>, 127.0.0.1) as the CLI's `server start` does. argv[2] = port.
// Prints one JSON line: {range, reserved, mode, client: {result, localPort}, tcp: [{local, remote, st}], listen}.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';

const port = Number(process.argv[2]);
const mode = process.argv[3];
const healthPort = 8090;
const hexPort = text => Number.parseInt(text.split(':')[1], 16);
const tcp = () => readFileSync('/proc/net/tcp', 'utf8').split('\n').slice(1).filter(Boolean).map(l => l.trim().split(/\s+/))
	.filter(f => hexPort(f[1]) === port).map(f => ({ local: f[1], remote: f[2], st: f[3] }));
const tryListen = () => new Promise(resolve => {
	const server = net.createServer();
	server.once('error', error => resolve(error.code));
	server.listen(port, '127.0.0.1', () => server.close(() => resolve('ok')));
});

let client;
if (mode === 'self-connect') {
	client = await new Promise(resolve => {
		const socket = net.connect(port, '127.0.0.1');
		socket.once('connect', () => {
			const localPort = socket.localPort;
			socket.destroy();
			resolve({ result: 'connected', localPort });
		});
		socket.once('error', error => resolve({ result: error.code }));
	});
} else if (mode === 'client-time-wait') {
	const server = http.createServer((req, res) => res.end('ok'));
	await new Promise(resolve => server.listen(healthPort, '127.0.0.1', resolve));
	// The child prints its socket's local port; it exits right after the answer, as the healthcheck's `node -e` does.
	const script = `const http=require('node:http');http.get('http://127.0.0.1:${healthPort}/healthz',r=>{console.log(r.socket.localPort);process.exit(0)}).on('error',e=>{console.log(e.code);process.exit(1)})`;
	const out = await new Promise(resolve => execFile(process.execPath, ['-e', script], (error, stdout) => resolve(stdout.trim())));
	server.closeAllConnections();
	await new Promise(resolve => server.close(resolve));
	client = /^\d+$/.test(out) ? { result: 'fetched', localPort: Number(out) } : { result: out };
} else {
	throw new Error(`unknown mode ${mode}`);
}
// The close handshake on loopback: poll for the TIME_WAIT entry the client leaves (deadline 2 s; with the port reserved
// there is none, and the states are printed as seen either way).
const deadline = Date.now() + 2_000;
let seen = tcp();
while (client.localPort === port && !seen.some(e => e.st === '06') && Date.now() < deadline) {
	await new Promise(resolve => setTimeout(resolve, 10));
	seen = tcp();
}
const listen = await tryListen();
process.stdout.write(`${JSON.stringify({
	range: readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/).map(Number),
	reserved: readFileSync('/proc/sys/net/ipv4/ip_local_reserved_ports', 'utf8').trim(),
	mode, client, tcp: seen, listen,
})}\n`);

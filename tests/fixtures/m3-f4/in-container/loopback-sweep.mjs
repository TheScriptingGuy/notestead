// M3-F4 loopback client sweep (docs/test-plans/M3-F4.md, f4-c02/f4-c03). Runs INSIDE the headless container under test
// (`podman exec -i <c> node /opt/notestead-m3f4/loopback-sweep.mjs <host> <port> <intervalMs>`), so its sockets live in
// the container's network namespace. It does what the stack's healthcheck does, faster: connect to the supervisor's
// health port over loopback without binding (the kernel picks the source port from ip_local_port_range) and close
// first, so the client side stays in TIME_WAIT on that source port. No request is sent and nothing is read.
// It prints `SWEEPING` after the first connection attempt and, once stdin closes, one line
// `REPORT {"connections","errors":{code:n},"localPorts":[distinct, sorted],"first","last"}`.
import net from 'node:net';
import { createInterface } from 'node:readline';

const [host, portText, intervalText] = process.argv.slice(2);
const port = Number(portText);
const intervalMs = Number(intervalText ?? '20');
let stopped = false;
createInterface({ input: process.stdin }).on('close', () => {
	stopped = true;
});

let connections = 0;
const errors = {};
const localPorts = new Set();
const first = Date.now();
const once = () => new Promise(resolve => {
	const socket = net.connect(port, host);
	socket.once('connect', () => {
		connections++;
		localPorts.add(socket.localPort);
		socket.end();
	});
	socket.once('error', error => {
		errors[error.code] = (errors[error.code] ?? 0) + 1;
		resolve();
	});
	socket.once('close', resolve);
	socket.resume();
});

let announced = false;
while (!stopped) {
	await once();
	if (!announced) {
		announced = true;
		process.stdout.write('SWEEPING\n');
	}
	await new Promise(resolve => setTimeout(resolve, intervalMs));
}
process.stdout.write(`REPORT ${JSON.stringify({ connections, errors, localPorts: [...localPorts].sort((a, b) => a - b), first, last: Date.now() })}\n`);

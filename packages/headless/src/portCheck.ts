// ADR-0003 A12 §3: the Data API port must stay out of the kernel's ephemeral range, or a client socket in the container
// can be given it as its source port and `server start` then fails with EADDRINUSE. This pure check turns the raw
// contents of /proc/sys/net/ipv4/ip_local_port_range and ip_local_reserved_ports into the one-line startup warning.

const parseRange = (text: string): [number, number] | undefined => {
	const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(text);
	if (!m) return undefined;
	return [Number(m[1]), Number(m[2])];
};

// Comma-separated ports and `lo-hi` ranges; empty means nothing reserved. Returns undefined when unparsable.
const isReserved = (port: number, text: string): boolean | undefined => {
	let reserved = false;
	for (const entry of text.split(',').map(e => e.trim()).filter(e => e !== '')) {
		const m = /^(\d+)(?:-(\d+))?$/.exec(entry);
		if (!m) return undefined;
		const lo = Number(m[1]);
		const hi = m[2] === undefined ? lo : Number(m[2]);
		if (port >= lo && port <= hi) reserved = true;
	}
	return reserved;
};

export const ephemeralPortWarning = (port: number, portRange: string | undefined, reservedPorts: string | undefined): string | undefined => {
	if (portRange === undefined || reservedPorts === undefined) return undefined;
	const range = parseRange(portRange);
	if (!range) return undefined;
	const reserved = isReserved(port, reservedPorts);
	if (reserved === undefined) return undefined;
	if (port < range[0] || port > range[1] || reserved) return undefined;
	return `warning: the Data API port ${port} lies inside this container's ip_local_port_range (${range[0]}-${range[1]}), so the kernel can give it to a client socket and \`server start\` may then fail with EADDRINUSE; remove the ip_local_port_range override or reserve the port (podman/docker: --sysctl net.ipv4.ip_local_reserved_ports=${port}; compose: sysctls:)`;
};

// The DNS-2 AC1 negative cases (plan rows dns2-a1-n01 to n07): each committed invalid fixture is the valid one with
// exactly the edit listed here (the test applies the edits and compares). Erasable TypeScript only.
import { join } from 'node:path';
import { fixturesDir } from './repo.mts';

export const dns2Fixtures = join(fixturesDir, 'dns-2', 'workflows');
export const validDns2Fixture = join(dns2Fixtures, 'valid.yml.fixture');

export type Edit = [from: string, to: string];

export interface Dns2Case {
	// file name under tests/fixtures/dns-2/workflows/invalid/ (without the `.fixture` suffix)
	file: string;
	edits: Edit[];
	// the rule the checker names, and a snippet of the offending text it quotes
	rule: string;
	needle: string;
	why: string;
}

const dpkgLine = '          dpkg-query -W podman netavark aardvark-dns || echo "dpkg-query exit $?"\n';
const versionLine = '          podman version || echo "podman version exit $?"\n';
const rmB = '          podman network rm "$NETB" || echo "podman network rm exit $?"\n';
const runnerStart = '      - name: Runner DNS evidence (read-only)\n        id: runner-dns-evidence\n';
const stepBody = (from: string, to: string): string => from + to;

// The whole `runner-dns-evidence` step and the `contract` step that follows it, to be swapped (n04).
export const runnerStep = (valid: string): string => {
	const start = valid.indexOf(runnerStart);
	const end = valid.indexOf('      - name: Contract layer\n');
	return valid.slice(start, end);
};

export const contractStep = '      - name: Contract layer\n        id: contract\n        run: corepack yarn test:contract\n\n';

export const dns2Cases = (valid: string): Dns2Case[] => {
	const runner = runnerStep(valid);
	return [
		{
			file: 'n01-sudo-apt-install.yml', rule: 'forbidden-command', needle: 'sudo apt-get install',
			edits: [[dpkgLine, stepBody(dpkgLine, '          sudo apt-get install -y aardvark-dns\n')]],
			why: 'AC1 is read-only: a package install is rejected',
		},
		{
			file: 'n02-containers-conf-write.yml', rule: 'config-write', needle: 'containers.conf',
			edits: [[dpkgLine, stepBody(dpkgLine, '          cp /dev/null /etc/containers/containers.conf\n')]],
			why: 'AC1 writes no podman configuration',
		},
		{
			file: 'n03-dpkg-query-missing.yml', rule: 'missing-command', needle: 'dpkg-query -W podman netavark aardvark-dns',
			edits: [[dpkgLine, '']],
			why: 'AC1 names the three package versions',
		},
		{
			file: 'n04-step-after-contract.yml', rule: 'step-order', needle: 'runner-dns-evidence',
			edits: [[runner + contractStep, contractStep + runner]],
			why: 'the evidence is taken before the contract layer runs',
		},
		{
			file: 'n05-fallback-missing.yml', rule: 'missing-fallback', needle: 'podman version',
			edits: [[versionLine, '          podman version\n']],
			why: 'bash -e: a failing command must not end the step before the rest is collected',
		},
		{
			file: 'n06-redirect-to-file.yml', rule: 'forbidden-redirect', needle: '/tmp/podman-version.txt',
			edits: [[dpkgLine, stepBody(dpkgLine, '          echo collected > /tmp/podman-version.txt\n')]],
			why: 'only $GITHUB_STEP_SUMMARY, $GITHUB_OUTPUT and /dev/null may be written',
		},
		{
			file: 'n07-network-not-removed.yml', rule: 'network-not-removed', needle: 'podman network create --internal',
			edits: [[rmB, '']],
			why: 'every network the step creates is removed by the step',
		},
	];
};

export const applyEdits = (text: string, edits: Edit[]): string => {
	let out = text;
	for (const [from, to] of edits) {
		const at = out.indexOf(from);
		if (at < 0 || out.indexOf(from, at + 1) >= 0) throw new Error(`edit source must occur exactly once: ${JSON.stringify(from.slice(0, 80))}`);
		out = out.slice(0, at) + to + out.slice(at + from.length);
	}
	return out;
};

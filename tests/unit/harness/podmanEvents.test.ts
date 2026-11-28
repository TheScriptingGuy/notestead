// DNS2-AC2 (docs/test-plans/DNS-2.md dns2-u02 and u16): the normalisation of `podman events --format json` into the
// value-free `podman-events.jsonl` of tests/stack/podmanEvents.ts (plan D4), for podman 5.4.2 (the Pi) and 4.9.3 (the CI
// runners). Only test names appear in the samples.
import { describe, expect, test } from '@jest/globals';
import { normaliseEventLine, normaliseEventStream } from '../../stack/podmanEvents.ts';

const label = 'io.github.thescriptingguy.notestead.test';
const isTestName = (name: string): boolean => name.startsWith('nst-');

// Real podman 5.4.2 output on the Pi (pre-flight WO-0 step 6, test-results/verify/dns-2/pre/events-5.4.2.jsonl):
// `time` and `timeNano` are epoch seconds and nanoseconds; a network connect event has `network` and the container's ID but
// no name and no labels (`Attributes` is null).
const id = 'eb30316734732c875e49a95680cf3e48c961335e11a999086c595eb7a2874e61';
const start542 = `{"ID":"${id}","Image":"docker.io/library/node:22-bookworm-slim","Name":"nst-dns2-evsample-20846","Status":"start","time":1795858735,"timeNano":1795858735433697159,"Type":"container","Attributes":{"${label}":"contract"}}`;
const died542 = `{"ContainerExitCode":0,"ID":"${id}","Image":"docker.io/library/node:22-bookworm-slim","Name":"nst-dns2-evsample-20846","Status":"died","time":1795858735,"timeNano":1795858735634509488,"Type":"container","Attributes":{"${label}":"contract"}}`;
const connect542 = `{"ID":"${id}","network":"nst-dns2-netb-20846","Status":"connect","time":1795858736,"timeNano":1795858736463191760,"Type":"network","Attributes":null}`;

// podman 4.9.3, to be replaced by run E1's real sample (the `runner-dns-evidence` step). Built from the source at tag v4.9.3:
// libpod/events/config.go (struct Event: ContainerExitCode, ID, Image, Name, Network `json:"network"`, Status, Time time.Time with no
// json tag, Type, HealthStatus, embedded Details with Attributes) and libpod/events/events.go (Event.ToJSONString is
// json.Marshal(e)). So `Time` is an RFC 3339 string with nanoseconds and there is no `time` or `timeNano`.
const start493 = `{"ID":"${id}","Image":"docker.io/library/node:22-bookworm-slim","Name":"nst-ci-sample_server_1","Status":"start","Time":"2026-11-28T10:00:00.123456789Z","Type":"container","Attributes":{"${label}":"stack"}}`;
const connect493 = `{"ID":"${id}","network":"nst-ci-sample-front","Status":"connect","Time":"2026-11-28T10:00:01.5Z","Type":"network","Attributes":null}`;

describe('DNS2-AC2 podman events log', () => {
	describe('dns2-u02 events from podman 5.4.2 and 4.9.3 on one epoch-ms clock', () => {
		test('5.4.2: timeNano is floored to milliseconds', () => {
			expect(normaliseEventLine(start542, isTestName)).toEqual({ t: 1_795_858_735_433, type: 'container', status: 'start', name: 'nst-dns2-evsample-20846', test: true });
			expect(normaliseEventLine(died542, isTestName)).toEqual({ t: 1_795_858_735_634, type: 'container', status: 'died', name: 'nst-dns2-evsample-20846', test: true });
		});

		test('5.4.2: a network connect event names the network and, from the container events before it, the container', () => {
			const out = normaliseEventStream([start542, connect542].join('\n'), isTestName);
			expect(out[1]).toEqual({ t: 1_795_858_736_463, type: 'network', status: 'connect', name: 'nst-dns2-evsample-20846', network: 'nst-dns2-netb-20846', test: true });
		});

		test('4.9.3: the RFC 3339 Time field gives the same clock', () => {
			expect(normaliseEventLine(start493, isTestName)).toEqual({ t: Date.UTC(2026, 10, 28, 10, 0, 0, 123), type: 'container', status: 'start', name: 'nst-ci-sample_server_1', test: true });
			const out = normaliseEventStream([start493, connect493].join('\n'), isTestName);
			expect(out[1]).toEqual({ t: Date.UTC(2026, 10, 28, 10, 0, 1, 500), type: 'network', status: 'connect', name: 'nst-ci-sample_server_1', network: 'nst-ci-sample-front', test: true });
		});

		test('the stream keeps the order of its lines and skips blank ones', () => {
			const out = normaliseEventStream(`${start542}\n\n${died542}\n`, isTestName);
			expect(out.map(e => ('status' in e ? e.status : 'unparsed'))).toEqual(['start', 'died']);
		});
	});

	describe('dns2-u16 events are value-free', () => {
		const other = `{"ID":"aaaa","Image":"ghcr.io/example/other:main","Name":"byparr_byparr_1","Status":"start","time":1795858800,"timeNano":1795858800100000000,"Type":"container","Attributes":{"com.docker.compose.project":"byparr","PODMAN_SYSTEMD_UNIT":"podman-compose@byparr.service"}}`;
		const otherConnect = '{"ID":"aaaa","network":"byparr_default","Status":"connect","time":1795858800,"timeNano":1795858800200000000,"Type":"network","Attributes":null}';

		test('an unlabelled container name becomes other, with no attribute surviving', () => {
			const out = normaliseEventLine(other, isTestName);
			expect(out).toEqual({ t: 1_795_858_800_100, type: 'container', status: 'start', name: 'other', test: false });
			expect(JSON.stringify(out)).not.toMatch(/byparr|PODMAN_SYSTEMD_UNIT|ghcr\.io/);
		});

		test('a network connect of an unlabelled container and an unlabelled network are both other', () => {
			const out = normaliseEventStream([other, otherConnect].join('\n'), isTestName)[1];
			expect(out).toEqual({ t: 1_795_858_800_200, type: 'network', status: 'connect', name: 'other', network: 'other', test: false });
		});

		test('the test label alone is enough to keep a name, and the name predicate alone too', () => {
			const labelled = other.replace('"Attributes":{"com.docker.compose.project":"byparr","PODMAN_SYSTEMD_UNIT":"podman-compose@byparr.service"}', `"Attributes":{"${label}":"stack","extra":"dropped"}`);
			expect(normaliseEventLine(labelled, () => false)).toEqual({ t: 1_795_858_800_100, type: 'container', status: 'start', name: 'byparr_byparr_1', test: true });
			expect(normaliseEventLine(other.replace('byparr_byparr_1', 'nst-x_web_1'), isTestName)).toMatchObject({ name: 'nst-x_web_1', test: true });
		});

		test('a line that does not parse becomes {"unparsed":true,"keys":[...]} and nothing else of it survives', () => {
			expect(normaliseEventLine('not json at all', isTestName)).toEqual({ unparsed: true, keys: [] });
			expect(normaliseEventLine('{"Name":"byparr_byparr_1","Status":"start","secret":"x"}', isTestName)).toEqual({ unparsed: true, keys: ['Name', 'Status', 'secret'] });
			expect(normaliseEventLine('[1,2]', isTestName)).toEqual({ unparsed: true, keys: [] });
		});
	});
});

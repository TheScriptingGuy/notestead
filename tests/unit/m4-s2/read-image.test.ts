// ADR-0004 R-S2 §8 at the unit layer (docs/test-plans/M4-S2.md): the REST fallback's `read_image` returns the original image bytes
// (image/png|jpeg|gif|webp) up to 5 MiB (5 242 880), without resizing; `resolution` is accepted and ignored. Stub Data API
// (support.ts): `GET /resources/:id` gives the metadata (`mime`, `size`), `GET /resources/:id/file` the bytes.
//   ri01 a 5 MiB + 1 PNG → isError `This image is 5242881 bytes; the REST fallback can't resize images and returns at most 5 MiB. Open it
//        in Joplin, or use the passthrough.`; its bytes are never read (no GET /resources/:id/file).
//   ri02 a resource that is not an image (application/pdf; and text/plain) → isError `Resource <id> is not an image`; no file read.
//   ri03 control: a small PNG → one content item `{ type: 'image', mimeType: 'image/png', data: <its base64> }`, the same for
//        `resolution` low and high (ignored, no error); a JPEG, a GIF and a WebP give their own mimeType. The call ran with
//        withApi(fn, { resource: <id> }) (the attachment hold, M4-AC12).
//   ri04 boundary control: exactly 5 MiB is returned whole (sha256 of the decoded data equals the stub's bytes).
import { afterEach, describe, expect, test } from '@jest/globals';
import { createHash, randomBytes } from 'node:crypto';
import { imageCapBytes, imageTooLargeText, notAnImageText } from '../../support/m4s2Tools.ts';
import { startS2, tool } from './support.ts';
import type { S2UnderTest } from './support.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const id = (n: number): string => `d${String(n).padStart(31, '0')}`;

describe('M4-S2 R-S2 §8 read_image in the REST fallback (unit, stub Data API)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	const put = (u: S2UnderTest, rid: string, mime: string, bytes: Buffer, size = bytes.length): void => {
		u.stub.resources.set(rid, { id: rid, title: `${rid}.bin`, mime, size });
		u.stub.files.set(rid, bytes);
	};
	const fileReads = (u: S2UnderTest, rid: string): number => u.stub.requests.filter(r => r.path === `/resources/${rid}/file`).length;

	test('ri01 a 5 MiB + 1 image is refused with the R-S2 §8 text and its bytes are never read', async () => {
		s = await startS2({ passthrough: false });
		put(s, id(1), 'image/png', png, imageCapBytes + 1);
		const a = await tool(s, 'read_image', { id: id(1) });
		expect({ status: a.status, isError: a.result?.isError, content: a.result?.content, fileReads: fileReads(s, id(1)) })
			.toEqual({ status: 200, isError: true, content: [{ type: 'text', text: imageTooLargeText(imageCapBytes + 1) }], fileReads: 0 });
	});

	test('ri02 a resource that is not an image is refused, its bytes never read', async () => {
		s = await startS2({ passthrough: false });
		put(s, id(2), 'application/pdf', Buffer.from('%PDF-1.4'));
		put(s, id(3), 'text/plain', Buffer.from('plain'));
		const out: Record<string, unknown>[] = [];
		for (const rid of [id(2), id(3)]) {
			const a = await tool(s, 'read_image', { id: rid });
			out.push({ isError: a.result?.isError, content: a.result?.content, fileReads: fileReads(s, rid) });
		}
		expect(out).toEqual([id(2), id(3)].map(rid => ({ isError: true, content: [{ type: 'text', text: notAnImageText(rid) }], fileReads: 0 })));
	});

	test('ri03 control: small images come back whole with their mimeType; resolution is ignored; the call holds on the resource', async () => {
		s = await startS2({ passthrough: false });
		const others: [string, string][] = [['image/jpeg', id(5)], ['image/gif', id(6)], ['image/webp', id(7)]];
		put(s, id(4), 'image/png', png);
		for (const [mime, rid] of others) put(s, rid, mime, randomBytes(64));
		const out: Record<string, unknown>[] = [];
		const want: Record<string, unknown>[] = [];
		for (const resolution of [undefined, 'low', 'high']) {
			const before = s.calls.length;
			const a = await tool(s, 'read_image', { id: id(4), ...(resolution ? { resolution } : {}) });
			out.push({ resolution, isError: a.result?.isError === true, content: a.result?.content, holds: s.calls.slice(before).map(c => c.options?.resource ?? null) });
			want.push({ resolution, isError: false, content: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }], holds: [id(4)] });
		}
		for (const [mime, rid] of others) {
			const a = await tool(s, 'read_image', { id: rid });
			out.push({ mime, isError: a.result?.isError === true, content: (a.result?.content ?? []).map(c => ({ type: c.type, mimeType: c.mimeType, data: c.data === (s?.stub.files.get(rid) ?? Buffer.alloc(0)).toString('base64') })) });
			want.push({ mime, isError: false, content: [{ type: 'image', mimeType: mime, data: true }] });
		}
		expect(out).toEqual(want);
	});

	test('ri04 boundary control: an image of exactly 5 MiB is returned whole', async () => {
		s = await startS2({ passthrough: false });
		const bytes = Buffer.concat([png, randomBytes(imageCapBytes - png.length)]);
		put(s, id(8), 'image/png', bytes);
		const a = await tool(s, 'read_image', { id: id(8) });
		const data = a.result?.content?.[0]?.data;
		expect({ isError: a.result?.isError === true, type: a.result?.content?.[0]?.type, sha: typeof data === 'string' ? sha(Buffer.from(data, 'base64')) : null })
			.toEqual({ isError: false, type: 'image', sha: sha(bytes) });
	});
});

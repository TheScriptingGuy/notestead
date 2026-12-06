// A throwaway self-signed certificate for a test HTTPS stand-in (the COEP probe of M2-S7, the public front of M2-S8), made at start
// with `openssl` in a temp directory that `remove` deletes. Nothing here is committed and no key outlives the worker.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface SelfSigned {
	key: Buffer;
	cert: Buffer;
	// deletes the temp directory (idempotent)
	remove: () => void;
}

// `host`: the certificate's CN and its one subject alternative name. `needFor` names the harness part in the error when `openssl` is missing.
export const makeSelfSigned = (host: string, needFor: string): SelfSigned => {
	const dir = mkdtempSync(join(tmpdir(), 'nst-tls-'));
	const remove = (): void => rmSync(dir, { recursive: true, force: true });
	const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
		'-subj', `/CN=${host}`, '-addext', `subjectAltName=DNS:${host}`, '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { encoding: 'utf8' });
	if (made.error || made.status !== 0) {
		remove();
		throw new Error(`${needFor} needs \`openssl\` to make its throwaway certificate: ${made.error ? made.error.message : `exit ${made.status}: ${made.stderr.slice(-300)}`}`);
	}
	const key = readFileSync(join(dir, 'key.pem'));
	const cert = readFileSync(join(dir, 'cert.pem'));
	return { key, cert, remove };
};

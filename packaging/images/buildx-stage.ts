// The buildx staging step (M5-S2 seam I6; ADR-0006 R-M5-S2 §4): one exclusion list for both engines. podman reads the build context's
// `.containerignore`; `docker buildx` ignores it and reads `<Containerfile>.dockerignore` beside the file given to -f. So the buildx
// build runs from a staged copy of the Containerfile with that file written, byte for byte, from the context's `.containerignore`.
// Node's type stripping runs it: erasable syntax only.
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// Copies `containerfile` to `<work>/Containerfile`, writes `<work>/Containerfile.dockerignore` from `<context>/.containerignore` (when the
// context has one) and returns the staged Containerfile's path.
export const stageBuildxContainerfile = (containerfile: string, context: string, work: string): string => {
	const staged = join(work, 'Containerfile');
	copyFileSync(containerfile, staged);
	const source = join(context, '.containerignore');
	if (existsSync(source)) copyFileSync(source, `${staged}.dockerignore`);
	return staged;
};

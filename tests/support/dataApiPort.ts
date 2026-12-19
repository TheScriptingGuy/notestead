// The CLI Data API's port inside the headless container (ADR-0003 A12: 127.0.0.1:8091, outside the kernel's ephemeral
// range; 41184 before M3-F4). One constant for every test layer. The in-container probes (tests/fixtures/*/in-container)
// get it from the environment variable below, set on `podman exec`, and refuse to guess.
export const dataApiPort = 8091;
export const dataApiPortEnv = 'NST_DATA_API_PORT';
export const dataApiPortExecArgs = (): string[] => ['-e', `${dataApiPortEnv}=${dataApiPort}`];

// What the stdio bin tells a client when the Data API does not do what a tool asked (ADR-0004 R-S1b §4, R-S2 §5). stdio has no
// supervisor and no gate: the server it talks to is desktop Joplin or the gateway of a Notestead stack, and `data-api-client`'s errors
// say which. Only our own words, the URL variable's value (no token is ever in it) and the gateway's own 503 text are told.
import { DataApiHttpError, DataApiTimeoutError, DataApiUnreachableError } from './data-api-client/index.ts';
import { WholeText } from './sdkServer.ts';
import { defaultTimeoutSeconds, stdioEnvNames } from './stdioConfig.ts';

// The gateway's `{"error": "..."}` on a 503 is its own text ("The gateway is busy ..., retry in N s"). Bounded and printable only.
const gatewayText = /^[\x20-\x7e]{1,200}$/;

// ADR-0006 R-M5-S7 §11: the whole text when the Data API gave no answer within the timeout. Only the URL's origin is named (never its path, query or credentials).
export const timeoutText = (dataApiUrl: string, seconds: number): string => `the Joplin Data API at ${new URL(dataApiUrl).origin} did not answer within ${seconds} s; the call may or may not have been applied. Check that Joplin is running (or raise ${stdioEnvNames.timeout}), and read before you retry a write.`;

export const stdioDescribeRefusal = (dataApiUrl: string, timeoutSeconds = defaultTimeoutSeconds) => (error: unknown): string | WholeText | undefined => {
	if (error instanceof DataApiTimeoutError) return new WholeText(timeoutText(dataApiUrl, timeoutSeconds));
	const unreachable = `cannot reach the Joplin Data API at ${dataApiUrl}; check that Joplin is running with its Data API on, and ${stdioEnvNames.url}`;
	if (error instanceof DataApiUnreachableError) return unreachable;
	if (error instanceof DataApiHttpError) {
		// A route that does not exist: the gateway answers 404 to every path from a peer it does not serve (LAN only), and a wrong prefix
		// does the same. A missing note or notebook is a 404 the tools handle themselves, before it gets here.
		if (error.status === 404) return unreachable;
		if (error.status === 403) return `the Joplin Data API refused the token; check ${stdioEnvNames.token}`;
		if (error.status === 503 && error.error !== undefined && gatewayText.test(error.error)) return error.error;
	}
	return undefined;
};

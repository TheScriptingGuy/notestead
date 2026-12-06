// The link the web app shows for a published note (docs/test-plans/M2-S8.md D3). With the sync URL `<web origin>/joplin-server`, upstream
// builds `<web origin>/joplin-server/shares/<id>` (ShareService.shareUrl); anything else is a different link than the test typed the sync
// URL for, and fails with the link quoted. Pure: unit-tested in tests/unit/harness/shareLink.test.ts.
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Returns the share id; throws an Error naming the link otherwise.
export const shareIdFromLink = (link: string, webOrigin: string): string => {
	const match = new RegExp(`^${escapeRegExp(webOrigin)}/joplin-server/shares/([A-Za-z0-9]+)$`).exec(link);
	if (!match) throw new Error(`the share link ${JSON.stringify(link)} is not exactly ${webOrigin}/joplin-server/shares/<alphanumeric id>`);
	return match[1];
};

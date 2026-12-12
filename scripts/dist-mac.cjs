'use strict';
/**
 * The build of the macOS image.
 *
 *     node scripts/dist-mac.cjs arm64 | x64 | both
 *
 * The signature is chosen by itself:
 *
 * - if there is a certificate in the environment (CSC_LINK), the app is
 *   signed with it and notarized, and the person sees no questions from
 *   macOS at all;
 * - if there is no certificate, the signature is ad-hoc: without it the app
 *   does not start on Apple silicon at all, and macOS calls it "the app is
 *   damaged". The hardened runtime is off with ad-hoc: it checks the
 *   libraries and rejects Electron itself.
 *
 * So, for the app to open without extra questions, a Developer ID is
 * needed: put the certificate into the secrets and nothing else has to be
 * changed.
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const BUILDER = path.join(ROOT, 'node_modules', '.bin', 'electron-builder');

// The secrets that are not in the repository arrive as empty strings.
// electron-builder treats a given CSC_LINK as a path to a certificate and
// falls over: "not a file". We remove the empty variables, so that the build
// sees only what is really set.
for (const key of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_NAME', 'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) {
  if (process.env[key] === '') delete process.env[key];
}

const asked = process.argv[2] || 'arm64';
const arches = asked === 'both' ? ['arm64', 'x64'] : [asked];
const hasCertificate = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);

for (const arch of arches) {
  // The architecture by a flag, and not by a target: `--mac arm64`
  // electron-builder reads as a package type and falls over with "Unknown
  // target: arm64".
  const args = [BUILDER, '--mac', `--${arch}`, '--publish', 'never'];
  if (!hasCertificate) {
    args.push('-c.mac.identity=-', '-c.mac.hardenedRuntime=false');
  }
  const result = spawnSync(args[0], args.slice(1), { stdio: 'inherit', cwd: ROOT });
  if (result.status !== 0) process.exit(result.status || 1);
}

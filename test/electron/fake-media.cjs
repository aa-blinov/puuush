'use strict';
/**
 * A microphone for the checks on a machine that has none.
 *
 * The CI runner has not a single sound device, and getUserMedia answers
 * "Requested device not found": the recording failed before the check had time
 * to check anything. Chromium can substitute a fake device; on a real machine
 * with a microphone (the CI variable is absent) the checks stay on it.
 */
const { app } = require('electron');

if (process.env.CI) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}

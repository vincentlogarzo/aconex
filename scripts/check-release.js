'use strict';
// Stops a release if the tag and the plugin version differ.
const { version } = require('../aconex/.claude-plugin/plugin.json');

const tag = process.argv[2];
if (tag !== `v${version}`) {
  console.error(`The tag is ${tag}, but aconex/.claude-plugin/plugin.json says ${version}.`);
  process.exit(1);
}
console.log(`Ready to release ${tag}`);

#!/usr/bin/env node
import(process.argv[2] === '--m1' ? '../dist/server/server/m1.js' : '../dist/server/server/cli.js').catch((err) => {
  console.error(err);
  process.exit(1);
});

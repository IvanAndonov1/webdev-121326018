const { spawnSync } = require('node:child_process');

for (const gate of ['coverage:services', 'coverage:overall']) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', gate], {
    stdio: 'inherit',
  });

  if (result.error) {
    console.error(`Could not run ${gate}: ${result.error.message}`);
  }
  if (result.error || result.status !== 0) {
    process.exitCode = 1;
  }
}

import { Command, CommanderError } from 'commander';

import { runAnalyze } from './analyze';
import { runCorpus } from './corpus';

// The commander wiring lives here so the CLI surface is testable in process:
// runCli maps help and version to exit code 0, usage problems to 2, and lets
// command handlers decide the rest through their return values.
export async function runCli(argv: string[]): Promise<number> {
  let exitCode = 0;
  const program = new Command();
  program
    .name('agent-trace-lab')
    .description('Offline forensic analyzer for OTel-compatible JSON agent traces')
    .version('0.1.0');

  program
    .command('analyze')
    .description('analyze a single trace JSON file and print a forensic summary')
    .argument('<traceJson>', 'path to a trace JSON file')
    .action((traceJson: string) => {
      exitCode = runAnalyze(traceJson);
    })
    .exitOverride();

  program
    .command('corpus')
    .description('compare analyzer output against the ground-truth corpus')
    .option('--dir <directory>', 'corpus directory', 'fixtures/corpus')
    .action((options: { dir: string }) => {
      exitCode = runCorpus(options.dir);
    })
    .exitOverride();

  program.exitOverride();
  try {
    program.parse(argv, { from: 'user' });
  } catch (e) {
    if (e instanceof CommanderError) {
      return e.exitCode === 0 ? 0 : 2;
    }
    throw e;
  }
  return exitCode;
}

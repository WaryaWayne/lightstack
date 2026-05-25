export const buildLighthouseArgs = ({
  defaultChromeFlags,
  outputFile,
  passthroughArgs,
  url,
}: {
  readonly defaultChromeFlags?: string | undefined;
  readonly outputFile: string;
  readonly passthroughArgs: ReadonlyArray<string>;
  readonly url: string;
}): Array<string> => {
  const safePassthroughArgs = stripManagedLighthouseOutputArgs(passthroughArgs);
  const args = [url];

  args.push("--output=json");
  args.push(`--output-path=${outputFile}`);

  if (
    defaultChromeFlags !== undefined &&
    !hasOption(safePassthroughArgs, "--chrome-flags")
  ) {
    args.push(`--chrome-flags=${defaultChromeFlags}`);
  }

  if (
    !hasAnyOption(safePassthroughArgs, ["--quiet", "--verbose"]) &&
    !safePassthroughArgs.includes("--quiet")
  ) {
    args.push("--quiet");
  }

  args.push(...safePassthroughArgs);
  return args;
};

const hasAnyOption = (
  args: ReadonlyArray<string>,
  names: ReadonlyArray<string>,
): boolean => names.some((name) => hasOption(args, name));

const hasOption = (args: ReadonlyArray<string>, name: string): boolean =>
  args.some((arg) => arg === name || arg.startsWith(`${name}=`));

const stripManagedLighthouseOutputArgs = (
  args: ReadonlyArray<string>,
): Array<string> => {
  const filtered: Array<string> = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    const isManaged =
      arg === "--output" ||
      arg === "--output-path" ||
      arg.startsWith("--output=") ||
      arg.startsWith("--output-path=");

    if (!isManaged) {
      filtered.push(arg);
      continue;
    }

    if (arg === "--output" || arg === "--output-path") {
      index += 1;
    }
  }

  return filtered;
};

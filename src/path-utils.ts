export const joinPath = (...parts: ReadonlyArray<string>): string => {
  const filtered = parts.filter((part) => part.length > 0);

  if (filtered.length === 0) {
    return ".";
  }

  const first = filtered[0] ?? "";
  const absolute = first.startsWith("/");
  const joined = filtered
    .flatMap((part, index) =>
      part
        .split("/")
        .filter((segment) => segment.length > 0 || (index === 0 && absolute)),
    )
    .join("/");

  return absolute ? `/${joined.replace(/^\/+/, "")}` : joined;
};

export const dirname = (filePath: string): string => {
  const normalized = filePath.replace(/\/+$/, "");
  const slash = normalized.lastIndexOf("/");

  if (slash <= 0) {
    return slash === 0 ? "/" : ".";
  }

  return normalized.slice(0, slash);
};

export const relativePath = (from: string, to: string): string => {
  const fromParts = splitAbsolute(from);
  const toParts = splitAbsolute(to);
  let common = 0;

  while (
    common < fromParts.length &&
    common < toParts.length &&
    fromParts[common] === toParts[common]
  ) {
    common += 1;
  }

  const up = fromParts.slice(common).map(() => "..");
  const down = toParts.slice(common);
  const result = [...up, ...down].join("/");
  return result.length === 0 ? "." : result;
};

export const resolvePath = (...parts: ReadonlyArray<string>): string => {
  let absolute = false;
  const stack: Array<string> = [];

  for (const rawPart of parts) {
    if (rawPart.length === 0) {
      continue;
    }

    if (rawPart.startsWith("/")) {
      absolute = true;
      stack.length = 0;
    }

    for (const part of rawPart.split("/")) {
      if (part.length === 0 || part === ".") {
        continue;
      }

      if (part === "..") {
        if (stack.length > 0 && stack[stack.length - 1] !== "..") {
          stack.pop();
        } else if (!absolute) {
          stack.push(part);
        }
        continue;
      }

      stack.push(part);
    }
  }

  return absolute ? `/${stack.join("/")}` : stack.join("/") || ".";
};

const splitAbsolute = (value: string): ReadonlyArray<string> =>
  value
    .replace(/\/+$/, "")
    .split("/")
    .filter(Boolean);

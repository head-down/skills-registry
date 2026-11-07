import { UsageError } from "./errors.js";

export interface FlagSpec {
  /** 取布尔值的选项名。 */
  booleans?: readonly string[];
  /** 取一个字符串值的选项名。 */
  strings?: readonly string[];
  /** 短名或别名到规范名的映射，例如 { h: "help" }。 */
  aliases?: Readonly<Record<string, string>>;
}

export interface ParsedArgs {
  flags: Record<string, boolean | string>;
  positionals: string[];
}

/**
 * 手写参数解析：只认规范名，未知选项即用法错误。
 * 命令模块拿到的是去掉全局选项之后的 argv。
 */
export function parseFlags(argv: readonly string[], spec: FlagSpec = {}): ParsedArgs {
  const booleans = new Set(spec.booleans ?? []);
  const strings = new Set(spec.strings ?? []);
  const aliases = spec.aliases ?? {};
  const flags: Record<string, boolean | string> = {};
  const positionals: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "--") {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (!token.startsWith("-") || token === "-") {
      positionals.push(token);
      continue;
    }

    const bare = token.startsWith("--") ? token.slice(2) : token.slice(1);
    const separator = bare.indexOf("=");
    const rawName = separator === -1 ? bare : bare.slice(0, separator);
    const name = aliases[rawName] ?? rawName;

    if (booleans.has(name)) {
      if (separator !== -1) throw new UsageError(`选项 --${name} 不接受取值`);
      flags[name] = true;
      continue;
    }

    if (strings.has(name)) {
      if (separator !== -1) {
        flags[name] = bare.slice(separator + 1);
        continue;
      }
      const next = argv[index + 1];
      if (next === undefined) throw new UsageError(`选项 --${name} 缺少取值`);
      flags[name] = next;
      index += 1;
      continue;
    }

    throw new UsageError(`未知选项 --${rawName}`);
  }

  return { flags, positionals };
}

import { homedir } from "node:os";

/**
 * 用户主目录。测试把 HOME 与 USERPROFILE 同时指向临时目录，
 * 因此这里两个变量都看，最后才回落到平台默认值。
 */
export function homeDir(): string {
  const fromEnv = process.env.HOME ?? process.env.USERPROFILE;
  return fromEnv && fromEnv.length > 0 ? fromEnv : homedir();
}

/**
 * 码点序比较：避开 locale 差异（`localeCompare` 受 ICU 与环境变量影响），
 * 保证同一输入在任何机器上产出字节一致的顺序。
 */
export function compareKeys(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

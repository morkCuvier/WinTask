// 本地日期辅助：任务起始日期按用户本地时区计算 YYYY-MM-DD，避免 toISOString 的 UTC 偏移。

export function toLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

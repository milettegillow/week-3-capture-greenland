/**
 * Boot logger with timestamps
 */
let bootStartTime: number | null = null;

export function logBoot(message: string, data?: unknown): void {
  if (bootStartTime === null) {
    bootStartTime = performance.now();
  }
  const elapsed = (performance.now() - bootStartTime).toFixed(0);
  if (data !== undefined) {
    console.log(`[BOOT ${elapsed}ms] ${message}`, data);
  } else {
    console.log(`[BOOT ${elapsed}ms] ${message}`);
  }
}

export function resetBootTimer(): void {
  bootStartTime = null;
}

export interface SerialLogWindow {
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
}

export const SERIAL_LOG_ROW_HEIGHT_PX = 24;
export const SERIAL_LOG_VIRTUALIZE_THRESHOLD = 80;
export const SERIAL_LOG_OVERSCAN_ROWS = 12;

/**
 * Computes the visible slice & spacer heights for SerialLogCanvas so large
 * 2,000-line serial buffers only mount ~35-50 DOM nodes instead of re-diffing
 * thousands of rows on every incoming UART batch.
 */
export function computeSerialLogWindow(
  totalCount: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight = SERIAL_LOG_ROW_HEIGHT_PX,
  overscan = SERIAL_LOG_OVERSCAN_ROWS
): SerialLogWindow {
  if (totalCount <= 0) {
    return { startIndex: 0, endIndex: 0, topSpacerPx: 0, bottomSpacerPx: 0 };
  }

  if (totalCount <= SERIAL_LOG_VIRTUALIZE_THRESHOLD) {
    return { startIndex: 0, endIndex: totalCount, topSpacerPx: 0, bottomSpacerPx: 0 };
  }

  const safeRowHeight = Math.max(12, rowHeight);
  const safeViewport = Math.max(safeRowHeight * 4, viewportHeight || 400);
  const safeScrollTop = Math.max(0, scrollTop);

  const visibleStart = Math.floor(safeScrollTop / safeRowHeight);
  const visibleCount = Math.ceil(safeViewport / safeRowHeight) + 1;

  const startIndex = Math.max(0, Math.min(totalCount - 1, visibleStart - overscan));
  const endIndex = Math.min(totalCount, Math.max(startIndex + 1, visibleStart + visibleCount + overscan));

  return {
    startIndex,
    endIndex,
    topSpacerPx: startIndex * safeRowHeight,
    bottomSpacerPx: Math.max(0, (totalCount - endIndex) * safeRowHeight),
  };
}

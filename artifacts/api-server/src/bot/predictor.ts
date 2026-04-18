import {
  WingoColor,
  WingoResult,
  getWingoResult,
  getColorFrequency,
  getNumbersForColor,
} from "./wingo.js";

export interface SinglePrediction {
  color: WingoColor;
  number: number;
  confidence: string;
  strategy: string;
}

function getCurrentStreak(results: WingoResult[]): {
  color: WingoColor;
  length: number;
} | null {
  if (results.length === 0) return null;
  const last = results[results.length - 1]!;
  const sc = last.mixedColors[0]!;
  let length = 1;
  for (let i = results.length - 2; i >= 0; i--) {
    if (results[i]!.mixedColors.includes(sc)) length++;
    else break;
  }
  return { color: sc, length };
}

function antiColor(c: WingoColor): WingoColor {
  return c === "Red" ? "Green" : "Red";
}

function detectAlternating(results: WingoResult[]): boolean {
  if (results.length < 6) return false;
  const last6 = results.slice(-6).map((r) => r.mixedColors[0]!);
  for (let i = 0; i < 5; i++) {
    if (last6[i] === last6[i + 1]) return false;
  }
  return true;
}

function freqColor(
  results: WingoResult[],
  mode: "least" | "most",
  exclude?: WingoColor
): WingoColor {
  const freq = getColorFrequency(results);
  let best: WingoColor = "Red";
  let bestVal = mode === "least" ? Infinity : -Infinity;
  for (const [c, cnt] of Object.entries(freq) as [WingoColor, number][]) {
    if (c === "Violet" || c === exclude) continue;
    if (mode === "least" ? cnt < bestVal : cnt > bestVal) {
      bestVal = cnt;
      best = c as WingoColor;
    }
  }
  return best;
}

function bestNumberForColor(color: WingoColor, recentNums: number[]): number {
  const candidates = getNumbersForColor(color);
  const freq = new Map<number, number>();
  for (const n of candidates) freq.set(n, 0);
  for (const n of recentNums) {
    if (candidates.includes(n)) freq.set(n, (freq.get(n) ?? 0) + 1);
  }
  let leastFreq = Infinity;
  let pick = candidates[0]!;
  for (const [num, cnt] of freq.entries()) {
    if (cnt < leastFreq) { leastFreq = cnt; pick = num; }
  }
  return pick;
}

function analyzeColor(
  results: WingoResult[],
  window = 20
): { color: WingoColor; confidence: string; strategy: string } {
  const slice = results.slice(-window);
  if (slice.length < 3) {
    return { color: "Green", confidence: "Low", strategy: "No history" };
  }

  const freq = getColorFrequency(slice);
  const streak = getCurrentStreak(slice);
  const alternating = detectAlternating(slice);
  const last = slice[slice.length - 1]!.mixedColors[0]!;

  if (streak && streak.length >= 5) {
    return {
      color: antiColor(streak.color),
      confidence: "Very High",
      strategy: `${streak.length}× ${streak.color} streak — strong reversal expected`,
    };
  }
  if (streak && streak.length >= 3) {
    return {
      color: antiColor(streak.color),
      confidence: "High",
      strategy: `${streak.length}× ${streak.color} in a row — reversal likely`,
    };
  }
  if (alternating) {
    return {
      color: antiColor(last),
      confidence: "High",
      strategy: "RGRG alternating pattern — predicting opposite",
    };
  }
  if (streak && streak.length === 2) {
    return {
      color: antiColor(streak.color),
      confidence: "Medium-High",
      strategy: `2× ${streak.color} — often reverses next`,
    };
  }

  const redCnt = freq.Red;
  const greenCnt = freq.Green;
  const total = redCnt + greenCnt;
  if (total > 0 && Math.abs(redCnt - greenCnt) / total >= 0.2) {
    const least = redCnt < greenCnt ? "Red" : "Green";
    return {
      color: least,
      confidence: "Medium",
      strategy: `${least} is underdue (${freq[least]}/${total})`,
    };
  }

  const recent5 = slice.slice(-5);
  const r5freq = getColorFrequency(recent5);
  const recent5least = r5freq.Red <= r5freq.Green ? "Red" : "Green";
  return {
    color: recent5least,
    confidence: "Medium",
    strategy: `Recent 5-round analysis — ${recent5least} appeared less`,
  };
}

/**
 * Level 1 — Fresh prediction using primary analysis
 */
export function predictLevel1(results: WingoResult[]): SinglePrediction {
  const recentNums = results.map((r) => r.number);
  const { color, confidence, strategy } = analyzeColor(results, 20);
  return {
    color,
    number: bestNumberForColor(color, recentNums),
    confidence,
    strategy,
  };
}

/**
 * Level 2 — Level 1 lost. Use a wider window + consider switching color
 */
export function predictLevel2(
  results: WingoResult[],
  level1Color: WingoColor
): SinglePrediction {
  const recentNums = results.map((r) => r.number);
  const primary = analyzeColor(results, 30);

  // If primary agrees with Level 1 which already lost — try the opposite
  let color: WingoColor;
  let strategy: string;

  const streak = getCurrentStreak(results);
  if (streak && streak.length >= 2 && streak.color === level1Color) {
    // Level 1 color is now on a streak — switch strongly
    color = antiColor(level1Color);
    strategy = `Level 1 (${level1Color}) failed & now on streak — switching to ${color}`;
  } else if (primary.color === level1Color) {
    // Analysis still says same color but we lost — switch for recovery
    color = antiColor(level1Color);
    strategy = `Recovery switch: Level 1 (${level1Color}) lost — now trying ${color}`;
  } else {
    // Analysis says a different color than Level 1 — follow it
    color = primary.color;
    strategy = `${primary.strategy} (Level 2 recovery)`;
  }

  return {
    color,
    number: bestNumberForColor(color, recentNums),
    confidence: "Medium-High",
    strategy,
  };
}

/**
 * Level 3 — Levels 1 & 2 both lost. Final attempt — pick the most "due" color
 * from a short recent window (the other color should be coming soon)
 */
export function predictLevel3(
  results: WingoResult[],
  level1Color: WingoColor,
  level2Color: WingoColor
): SinglePrediction {
  const recentNums = results.map((r) => r.number);
  const recent10 = results.slice(-10);
  const freq10 = getColorFrequency(recent10);

  // Pick the color with least appearances in last 10
  let color: WingoColor;
  if (
    level1Color !== "Red" &&
    level2Color !== "Red" &&
    freq10.Red <= freq10.Green
  ) {
    color = "Red";
  } else if (
    level1Color !== "Green" &&
    level2Color !== "Green" &&
    freq10.Green <= freq10.Red
  ) {
    color = "Green";
  } else {
    // Both colors tried, pick the overall least-frequent one from last 10
    color = freq10.Red <= freq10.Green ? "Red" : "Green";
  }

  const streak = getCurrentStreak(results);
  let strategy = `Final level — ${color} is most due (last 10: R:${freq10.Red} G:${freq10.Green})`;
  if (streak && streak.length >= 3) {
    color = antiColor(streak.color);
    strategy = `Final level — strong reversal after ${streak.length}× ${streak.color}`;
  }

  return {
    color,
    number: bestNumberForColor(color, recentNums),
    confidence: "High",
    strategy,
  };
}

export function buildRecentResults(cachedNumbers: number[]): WingoResult[] {
  return cachedNumbers.map((n) => getWingoResult(n));
}

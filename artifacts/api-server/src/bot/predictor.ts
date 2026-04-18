import {
  WingoColor,
  WingoResult,
  getWingoResult,
  getColorFrequency,
  getNumbersForColor,
} from "./wingo.js";

export interface LevelPrediction {
  color: WingoColor;
  number: number;
}

export interface ThreeLevelPrediction {
  color: WingoColor;
  level1: LevelPrediction;
  level2: LevelPrediction;
  level3: LevelPrediction;
  confidence: string;
  strategyUsed: string;
}

function getCurrentStreak(results: WingoResult[]): {
  color: WingoColor;
  length: number;
} | null {
  if (results.length === 0) return null;
  const last = results[results.length - 1]!;
  const streakColor = last.mixedColors[0]!;
  let length = 1;
  for (let i = results.length - 2; i >= 0; i--) {
    if (results[i]!.mixedColors.includes(streakColor)) {
      length++;
    } else {
      break;
    }
  }
  return { color: streakColor, length };
}

function antiColor(c: WingoColor): WingoColor {
  return c === "Red" ? "Green" : "Red";
}

function detectAlternatingPattern(results: WingoResult[]): boolean {
  if (results.length < 6) return false;
  const last6 = results.slice(-6).map((r) => r.mixedColors[0]!);
  for (let i = 0; i < 5; i++) {
    if (last6[i] === last6[i + 1]) return false;
  }
  return true;
}

function pickBestColor(results: WingoResult[]): {
  color: WingoColor;
  confidence: string;
  strategy: string;
} {
  const freq = getColorFrequency(results);
  const streak = getCurrentStreak(results);
  const alternating = detectAlternatingPattern(results);
  const last = results[results.length - 1]!.mixedColors[0]!;

  if (streak && streak.length >= 4) {
    return {
      color: antiColor(streak.color),
      confidence: "High",
      strategy: `Anti-streak (${streak.length}x ${streak.color} in a row)`,
    };
  }

  if (alternating) {
    return {
      color: antiColor(last),
      confidence: "High",
      strategy: "Alternating pattern detected — predict opposite",
    };
  }

  if (streak && streak.length === 3) {
    return {
      color: antiColor(streak.color),
      confidence: "Medium-High",
      strategy: `Streak-break (3x ${streak.color})`,
    };
  }

  if (streak && streak.length === 2) {
    return {
      color: antiColor(streak.color),
      confidence: "Medium",
      strategy: `Anti-streak (2x ${streak.color})`,
    };
  }

  const redCount = freq.Red;
  const greenCount = freq.Green;
  const diff = Math.abs(redCount - greenCount);
  const total = redCount + greenCount;

  if (diff >= Math.ceil(total * 0.25)) {
    const lessFreq: WingoColor = redCount < greenCount ? "Red" : "Green";
    return {
      color: lessFreq,
      confidence: "Medium",
      strategy: `Frequency balance — ${lessFreq} is underdue`,
    };
  }

  const recentSlice = results.slice(-5);
  const recentFreq = getColorFrequency(recentSlice);
  const recentLeast: WingoColor =
    recentFreq.Red <= recentFreq.Green ? "Red" : "Green";

  return {
    color: recentLeast,
    confidence: "Low-Medium",
    strategy: `Recent frequency — ${recentLeast} appeared less in last 5`,
  };
}

function getTopNumbersForColor(
  color: WingoColor,
  recentNumbers: number[],
  count: number
): number[] {
  const candidates = getNumbersForColor(color);
  const freq = new Map<number, number>();
  for (const n of candidates) freq.set(n, 0);

  for (const n of recentNumbers) {
    if (candidates.includes(n)) {
      freq.set(n, (freq.get(n) ?? 0) + 1);
    }
  }

  return [...freq.entries()]
    .sort((a, b) => a[1] - b[1])
    .slice(0, count)
    .map(([num]) => num);
}

export function generatePrediction(
  recentResults: WingoResult[]
): ThreeLevelPrediction {
  const recentNumbers = recentResults.map((r) => r.number);

  if (recentResults.length < 3) {
    return {
      color: "Green",
      level1: { color: "Green", number: 1 },
      level2: { color: "Green", number: 3 },
      level3: { color: "Green", number: 7 },
      confidence: "Low",
      strategyUsed: "No history — default Green",
    };
  }

  const { color, confidence, strategy } = pickBestColor(recentResults);

  const topNumbers = getTopNumbersForColor(color, recentNumbers, 3);

  while (topNumbers.length < 3) {
    const all = getNumbersForColor(color);
    for (const n of all) {
      if (!topNumbers.includes(n)) {
        topNumbers.push(n);
        if (topNumbers.length === 3) break;
      }
    }
  }

  return {
    color,
    level1: { color, number: topNumbers[0]! },
    level2: { color, number: topNumbers[1]! },
    level3: { color, number: topNumbers[2]! },
    confidence,
    strategyUsed: strategy,
  };
}

export function buildRecentResults(cachedNumbers: number[]): WingoResult[] {
  return cachedNumbers.map((n) => getWingoResult(n));
}

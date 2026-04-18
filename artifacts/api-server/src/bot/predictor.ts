import {
  WingoColor,
  WingoResult,
  getWingoResult,
  getBestNumberForColor,
} from "./wingo.js";

export interface LevelPrediction {
  color: WingoColor;
  number: number;
}

export interface ThreeLevelPrediction {
  level1: LevelPrediction;
  level2: LevelPrediction;
  level3: LevelPrediction;
  confidence: string;
}

function getColorFrequency(
  results: WingoResult[]
): Record<WingoColor, number> {
  const freq: Record<WingoColor, number> = { Red: 0, Green: 0, Violet: 0 };
  for (const r of results) {
    for (const c of r.mixedColors) {
      freq[c]++;
    }
  }
  return freq;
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

function antiStreakColor(streakColor: WingoColor): WingoColor {
  if (streakColor === "Red") return "Green";
  if (streakColor === "Green") return "Red";
  return "Red";
}

function getMomentumColor(freq: Record<WingoColor, number>): WingoColor {
  let best: WingoColor = "Red";
  let bestCount = -1;
  for (const [color, count] of Object.entries(freq) as [WingoColor, number][]) {
    if (color === "Violet") continue;
    if (count > bestCount) {
      bestCount = count;
      best = color;
    }
  }
  return best;
}

function getLeastFreqColor(freq: Record<WingoColor, number>): WingoColor {
  let leastColor: WingoColor = "Red";
  let leastCount = Infinity;
  for (const [color, count] of Object.entries(freq) as [WingoColor, number][]) {
    if (color === "Violet") continue;
    if (count < leastCount) {
      leastCount = count;
      leastColor = color;
    }
  }
  return leastColor;
}

function getPatternColor(results: WingoResult[]): WingoColor {
  if (results.length < 4) return "Green";
  const last4 = results.slice(-4).map((r) => r.mixedColors[0]!);
  if (last4[0] === last4[2] && last4[1] === last4[3]) {
    return last4[2] === "Red" ? "Green" : "Red";
  }
  const streak = getCurrentStreak(results);
  if (streak && streak.length >= 3) {
    return antiStreakColor(streak.color);
  }
  return getMomentumColor(getColorFrequency(results));
}

export function generatePrediction(
  recentResults: WingoResult[]
): ThreeLevelPrediction {
  const recentNumbers = recentResults.map((r) => r.number);

  let level1Color: WingoColor;
  let level2Color: WingoColor;
  let level3Color: WingoColor;
  let confidence: string;

  if (recentResults.length === 0) {
    level1Color = "Green";
    level2Color = "Red";
    level3Color = "Green";
    confidence = "Low (no history)";
  } else {
    const freq = getColorFrequency(recentResults);
    const streak = getCurrentStreak(recentResults);

    if (streak && streak.length >= 3) {
      level1Color = antiStreakColor(streak.color);
      level2Color = streak.length >= 5 ? streak.color : antiStreakColor(streak.color);
      level3Color = getPatternColor(recentResults);
      confidence = `High (streak of ${streak.length} ${streak.color})`;
    } else if (streak && streak.length === 2) {
      level1Color = antiStreakColor(streak.color);
      level2Color = getLeastFreqColor(freq);
      level3Color = getPatternColor(recentResults);
      confidence = "Medium (streak of 2)";
    } else {
      level1Color = getMomentumColor(freq);
      level2Color = getLeastFreqColor(freq);
      level3Color = getPatternColor(recentResults);
      confidence = "Medium (frequency-based)";
    }
  }

  const allColors = [level1Color, level2Color, level3Color];
  if (allColors[0] === allColors[1]) {
    level2Color = level1Color === "Red" ? "Green" : "Red";
  }
  if (allColors[2] === allColors[0] || allColors[2] === allColors[1]) {
    level3Color = ([
      "Red",
      "Green",
      "Violet",
    ] as WingoColor[]).find(
      (c) => c !== level1Color && c !== level2Color
    ) ?? "Violet";
  }

  return {
    level1: {
      color: level1Color,
      number: getBestNumberForColor(level1Color, recentNumbers),
    },
    level2: {
      color: level2Color,
      number: getBestNumberForColor(level2Color, recentNumbers),
    },
    level3: {
      color: level3Color,
      number: getBestNumberForColor(level3Color, recentNumbers),
    },
    confidence,
  };
}

export function buildRecentResults(
  cachedNumbers: number[]
): WingoResult[] {
  return cachedNumbers.map((n) => getWingoResult(n));
}

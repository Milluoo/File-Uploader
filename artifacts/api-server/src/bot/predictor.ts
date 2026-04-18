import {
  WingoColor,
  WingoResult,
  getWingoResult,
  getBestNumberForColor,
  getColorFrequency,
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

function getMostFreqColor(
  freq: Record<WingoColor, number>,
  exclude?: WingoColor
): WingoColor {
  let best: WingoColor = "Red";
  let bestCount = -1;
  for (const [color, cnt] of Object.entries(freq) as [WingoColor, number][]) {
    if (color === "Violet" || color === exclude) continue;
    if (cnt > bestCount) {
      bestCount = cnt;
      best = color;
    }
  }
  return best;
}

function getLeastFreqColor(
  freq: Record<WingoColor, number>,
  exclude?: WingoColor
): WingoColor {
  let least: WingoColor = "Green";
  let leastCount = Infinity;
  for (const [color, cnt] of Object.entries(freq) as [WingoColor, number][]) {
    if (color === "Violet" || color === exclude) continue;
    if (cnt < leastCount) {
      leastCount = cnt;
      least = color;
    }
  }
  return least;
}

function detectAlternatingPattern(results: WingoResult[]): boolean {
  if (results.length < 6) return false;
  const last6 = results.slice(-6).map((r) => r.mixedColors[0]!);
  for (let i = 0; i < 5; i++) {
    if (last6[i] === last6[i + 1]) return false;
  }
  return true;
}

function getHotColdStrategy(
  results: WingoResult[],
  windowSize = 10
): { hot: WingoColor; cold: WingoColor } {
  const recent = results.slice(-windowSize);
  const freq = getColorFrequency(recent);
  const hot = getMostFreqColor(freq);
  const cold = getLeastFreqColor(freq, hot);
  return { hot, cold };
}

export function generatePrediction(
  recentResults: WingoResult[]
): ThreeLevelPrediction {
  const recentNumbers = recentResults.map((r) => r.number);

  let level1Color: WingoColor;
  let level2Color: WingoColor;
  let level3Color: WingoColor;
  let confidence: string;
  let strategyUsed: string;

  if (recentResults.length < 3) {
    level1Color = "Green";
    level2Color = "Red";
    level3Color = "Violet";
    confidence = "Low";
    strategyUsed = "No history — default spread";
  } else {
    const freq = getColorFrequency(recentResults);
    const streak = getCurrentStreak(recentResults);
    const alternating = detectAlternatingPattern(recentResults);
    const { hot, cold } = getHotColdStrategy(recentResults, 10);
    const last = recentResults[recentResults.length - 1]!.mixedColors[0]!;

    if (streak && streak.length >= 4) {
      level1Color = antiColor(streak.color);
      level2Color = streak.color;
      level3Color = "Violet";
      confidence = "High";
      strategyUsed = `Anti-streak (${streak.length}x ${streak.color})`;
    } else if (alternating) {
      level1Color = antiColor(last);
      level2Color = last;
      level3Color = "Violet";
      confidence = "High";
      strategyUsed = "Alternating pattern detected";
    } else if (streak && streak.length === 3) {
      level1Color = antiColor(streak.color);
      level2Color = getLeastFreqColor(freq);
      level3Color = "Violet";
      confidence = "Medium-High";
      strategyUsed = `Streak-break (3x ${streak.color})`;
    } else if (streak && streak.length === 2) {
      level1Color = cold;
      level2Color = antiColor(streak.color);
      level3Color = "Violet";
      confidence = "Medium";
      strategyUsed = `Hot-cold + streak (2x ${streak.color})`;
    } else {
      level1Color = cold;
      level2Color = hot === cold ? antiColor(cold) : hot;
      level3Color = "Violet";
      confidence = "Medium";
      strategyUsed = "Hot-cold frequency analysis";
    }
  }

  if (level1Color === level2Color) {
    level2Color = antiColor(level1Color);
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
    strategyUsed,
  };
}

export function buildRecentResults(cachedNumbers: number[]): WingoResult[] {
  return cachedNumbers.map((n) => getWingoResult(n));
}

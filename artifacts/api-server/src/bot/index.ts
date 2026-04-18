import { Telegraf, Markup } from "telegraf";
import { db } from "@workspace/db";
import { predictionsTable, wingoResultsCache } from "@workspace/db";
import { desc, eq, and, sql } from "drizzle-orm";
import {
  predictLevel1,
  predictLevel2,
  predictLevel3,
  buildRecentResults,
} from "./predictor.js";
import {
  getWingoResult,
  getColorFrequency,
  colorEmoji,
  sizeEmoji,
  checkColorWin,
  WingoColor,
} from "./wingo.js";
import { logger } from "../lib/logger.js";
import crypto from "crypto";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");

export const bot = new Telegraf(token);

// ── Helpers ────────────────────────────────────────────────────────────────

async function getRecentNumbers(limit = 40): Promise<number[]> {
  const rows = await db
    .select({ number: wingoResultsCache.number })
    .from(wingoResultsCache)
    .orderBy(desc(wingoResultsCache.fetchedAt))
    .limit(limit);
  return rows.map((r) => r.number).reverse();
}

async function saveToCache(number: number) {
  const result = getWingoResult(number);
  await db
    .insert(wingoResultsCache)
    .values({
      period: Date.now().toString(),
      number,
      color: result.color,
      size: result.size,
    })
    .onConflictDoNothing();
}

async function getUserState(userId: number): Promise<{
  nextLevel: number;
  cycleId: string;
  lastPred: typeof predictionsTable.$inferSelect | null;
  cycleHistory: typeof predictionsTable.$inferSelect[];
}> {
  // Get last 3 predictions for this user (one full cycle)
  const recent = await db
    .select()
    .from(predictionsTable)
    .where(eq(predictionsTable.telegramUserId, userId))
    .orderBy(desc(predictionsTable.createdAt))
    .limit(3);

  if (recent.length === 0) {
    return {
      nextLevel: 1,
      cycleId: crypto.randomUUID(),
      lastPred: null,
      cycleHistory: [],
    };
  }

  const lastPred = recent[0]!;

  // If last prediction has no result yet — user hasn't submitted result
  if (lastPred.won === null) {
    return {
      nextLevel: lastPred.level,
      cycleId: lastPred.cycleId,
      lastPred,
      cycleHistory: recent.filter((r) => r.cycleId === lastPred.cycleId),
    };
  }

  // If last prediction WON → start fresh Level 1
  if (lastPred.won === true) {
    return {
      nextLevel: 1,
      cycleId: crypto.randomUUID(),
      lastPred,
      cycleHistory: [],
    };
  }

  // Last prediction LOST
  const nextLevel = lastPred.level >= 3 ? 1 : lastPred.level + 1;
  const cycleId =
    nextLevel === 1 ? crypto.randomUUID() : lastPred.cycleId;

  const cycleHistory = recent.filter((r) => r.cycleId === lastPred.cycleId);

  return { nextLevel, cycleId, lastPred, cycleHistory };
}

function mainMenuKeyboard() {
  return Markup.keyboard([
    ["🔮 Predict", "✅ Enter Result"],
    ["📊 Stats", "🕐 Recent"],
    ["📈 Analysis"],
  ]).resize();
}

function numberKeyboard() {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback("0️⃣", "num_0"),
      Markup.button.callback("1️⃣", "num_1"),
      Markup.button.callback("2️⃣", "num_2"),
      Markup.button.callback("3️⃣", "num_3"),
      Markup.button.callback("4️⃣", "num_4"),
    ],
    [
      Markup.button.callback("5️⃣", "num_5"),
      Markup.button.callback("6️⃣", "num_6"),
      Markup.button.callback("7️⃣", "num_7"),
      Markup.button.callback("8️⃣", "num_8"),
      Markup.button.callback("9️⃣", "num_9"),
    ],
  ]);
}

function levelBadge(level: number): string {
  if (level === 1) return "1️⃣ Level 1";
  if (level === 2) return "2️⃣ Level 2";
  return "3️⃣ Level 3";
}

function levelWarning(level: number): string {
  if (level === 1) return "";
  if (level === 2) return "\n⚠️ _Level 1 lost — recovery prediction_";
  return "\n🚨 _Level 1 & 2 lost — final level prediction_";
}

// ── Bot Commands ────────────────────────────────────────────────────────────

bot.start((ctx) => {
  const name = ctx.from.first_name ?? "there";
  ctx.reply(
    `👋 Welcome, *${name}*!\n\n` +
      `I'm your *Wingo 3-Level Predictor* 🎯\n\n` +
      `I use pattern analysis to give you predictions across *3 levels*. ` +
      `Each level is smarter than the last:\n\n` +
      `🔹 *Level 1* — Primary prediction\n` +
      `🔹 *Level 2* — Recovery prediction (if Level 1 loses)\n` +
      `🔹 *Level 3* — Final prediction (if Level 2 also loses)\n\n` +
      `The algorithm adjusts after every loss to pick the most likely color for the next round.\n\n` +
      `*How to use:*\n` +
      `1️⃣ Tap 🔮 *Predict* before each Wingo round\n` +
      `2️⃣ After the result, tap ✅ *Enter Result* and pick the number (0–9)\n` +
      `3️⃣ The bot detects win/loss and tells you the next level\n\n` +
      `_The more results you enter, the smarter predictions get!_`,
    { parse_mode: "Markdown", ...mainMenuKeyboard() }
  );
});

bot.help((ctx) => {
  ctx.reply(
    `*🤖 Wingo 3-Level Predictor — Help*\n\n` +
      `🔮 *Predict* — Get a prediction for the current level\n` +
      `✅ *Enter Result* — Submit Wingo result (tap 0–9 buttons)\n` +
      `📊 *Stats* — Your win rates and streak info\n` +
      `🕐 *Recent* — Last 10 predictions with results\n` +
      `📈 *Analysis* — Pattern analysis of recent results\n\n` +
      `*3-Level Cycle:*\n` +
      `✅ Win at any level → reset to Level 1\n` +
      `❌ Lose Level 1 → go to Level 2\n` +
      `❌ Lose Level 2 → go to Level 3\n` +
      `❌ Lose Level 3 → reset to Level 1\n\n` +
      `*Color Rules:*\n` +
      `🔴 Red: 2, 4, 6, 8 | 🟢 Green: 1, 3, 7, 9\n` +
      `🟣 Violet: 0 (Red+Violet), 5 (Green+Violet)`,
    { parse_mode: "Markdown", ...mainMenuKeyboard() }
  );
});

bot.hears("🔮 Predict", async (ctx) => {
  const userId = ctx.from.id;
  const username = ctx.from.username ?? ctx.from.first_name ?? "User";

  try {
    const { nextLevel, cycleId, cycleHistory } = await getUserState(userId);
    const recentNumbers = await getRecentNumbers(40);
    const recentResults = buildRecentResults(recentNumbers);

    let pred;
    if (nextLevel === 1) {
      pred = predictLevel1(recentResults);
    } else if (nextLevel === 2) {
      // Pass the ACTUAL color that appeared when Level 1 lost (not the predicted color)
      const level1ActualColor = cycleHistory.find((r) => r.level === 1)?.actualColor as WingoColor ?? "Green";
      pred = predictLevel2(recentResults, level1ActualColor);
    } else {
      // Pass the ACTUAL color that appeared when Level 2 lost
      const level2ActualColor = cycleHistory.find((r) => r.level === 2)?.actualColor as WingoColor ?? "Red";
      pred = predictLevel3(recentResults, level2ActualColor);
    }

    await db.insert(predictionsTable).values({
      telegramUserId: userId,
      telegramUsername: username,
      level: nextLevel,
      cycleId,
      predColor: pred.color,
      predNumber: pred.number,
    });

    const last5 = recentResults.slice(-5).map((r) => colorEmoji(r.mixedColors[0]!)).join(" ");

    const msg =
      `🎯 *${levelBadge(nextLevel)} Prediction*\n` +
      `━━━━━━━━━━━━━━━━━━\n\n` +
      `🎨 *Color:* ${colorEmoji(pred.color)} *${pred.color}*\n` +
      `🔢 *Number:* #${pred.number}\n\n` +
      `🧠 *Strategy:* ${pred.strategy}\n` +
      `📈 *Confidence:* ${pred.confidence}\n` +
      `🕐 *Last 5:* ${last5 || "—"}\n` +
      levelWarning(nextLevel) +
      `\n\n_After the round ends, tap_ ✅ *Enter Result*`;

    await ctx.reply(msg, { parse_mode: "Markdown", ...mainMenuKeyboard() });
  } catch (err) {
    logger.error({ err }, "Error generating prediction");
    ctx.reply("❌ Error. Please try again.");
  }
});

bot.hears("✅ Enter Result", (ctx) => {
  ctx.reply(
    "🎲 *What was the Wingo result?*\nTap the number (0–9):",
    { parse_mode: "Markdown", ...numberKeyboard() }
  );
});

async function handleResult(
  userId: number,
  actualNum: number,
  replyFn: (msg: string, extra?: any) => Promise<any>
) {
  const actualResult = getWingoResult(actualNum);
  await saveToCache(actualNum);

  // Find the last pending prediction for this user
  const pending = await db
    .select()
    .from(predictionsTable)
    .where(
      and(
        eq(predictionsTable.telegramUserId, userId),
        sql`${predictionsTable.won} IS NULL`
      )
    )
    .orderBy(desc(predictionsTable.createdAt))
    .limit(1);

  if (pending.length === 0) {
    await replyFn(
      `✅ *Result saved:* ${actualNum} — ${colorEmoji(actualResult.color as WingoColor)} *${actualResult.color}* | ${sizeEmoji(actualResult.size as "Big" | "Small")}\n\n` +
        `_No pending prediction. Tap_ 🔮 *Predict* _first!_`,
      { parse_mode: "Markdown", ...mainMenuKeyboard() }
    );
    return;
  }

  const pred = pending[0]!;
  const won = checkColorWin(pred.predColor as WingoColor, actualResult);
  const exactNum = pred.predNumber === actualNum;

  await db
    .update(predictionsTable)
    .set({
      actualNumber: actualNum,
      actualColor: actualResult.color,
      actualSize: actualResult.size,
      won,
      period: Date.now().toString(),
    })
    .where(eq(predictionsTable.id, pred.id));

  // Determine next level
  let nextMsg = "";
  if (won) {
    nextMsg = `\n🔄 *Next:* Reset to 🔹 Level 1 — tap 🔮 *Predict*`;
  } else if (pred.level < 3) {
    nextMsg = `\n🔄 *Next:* Move to ${levelBadge(pred.level + 1)} — tap 🔮 *Predict*`;
  } else {
    nextMsg = `\n🔄 *Next:* Cycle reset to Level 1 — tap 🔮 *Predict*`;
  }

  const banner = won ? "🏆 *WIN!*" : "❌ *LOSS*";
  const colorCheck = won
    ? `✅ *${pred.predColor}* was correct!`
    : `❌ *${pred.predColor}* was wrong. Result: *${actualResult.color}*`;

  let msg =
    `${banner} — ${levelBadge(pred.level)}\n` +
    `━━━━━━━━━━━━━━━━━━\n\n` +
    `🎲 *Result:* \`${actualNum}\` ${colorEmoji(actualResult.color as WingoColor)} *${actualResult.color}* | ${sizeEmoji(actualResult.size as "Big" | "Small")}\n\n` +
    `🎯 *Prediction:* ${colorEmoji(pred.predColor as WingoColor)} *${pred.predColor}* #${pred.predNumber}\n` +
    `${colorCheck}\n`;

  if (won && exactNum) {
    msg += `🎯 *EXACT NUMBER HIT! Maximum win!*\n`;
  }

  msg += nextMsg;

  await replyFn(msg, { parse_mode: "Markdown", ...mainMenuKeyboard() });
}

for (let i = 0; i <= 9; i++) {
  bot.action(`num_${i}`, async (ctx) => {
    await ctx.answerCbQuery(`Result: ${i}`);
    await ctx.editMessageText(`✅ Result entered: *${i}*`, { parse_mode: "Markdown" });
    await handleResult(ctx.from.id, i, (msg, extra) => ctx.reply(msg, extra));
  });
}

bot.hears("📊 Stats", async (ctx) => {
  const userId = ctx.from.id;
  try {
    const rows = await db
      .select()
      .from(predictionsTable)
      .where(
        and(
          eq(predictionsTable.telegramUserId, userId),
          sql`${predictionsTable.won} IS NOT NULL`
        )
      );

    if (rows.length === 0) {
      return ctx.reply(
        "📊 No completed predictions yet.\nTap 🔮 *Predict* then ✅ *Enter Result* to start tracking!",
        { parse_mode: "Markdown", ...mainMenuKeyboard() }
      );
    }

    const total = rows.length;
    const wins = rows.filter((r) => r.won).length;
    const losses = total - wins;
    const pct = (n: number) => ((n / total) * 100).toFixed(1);

    const lvl1 = rows.filter((r) => r.level === 1);
    const lvl2 = rows.filter((r) => r.level === 2);
    const lvl3 = rows.filter((r) => r.level === 3);
    const lvl1Wins = lvl1.filter((r) => r.won).length;
    const lvl2Wins = lvl2.filter((r) => r.won).length;
    const lvl3Wins = lvl3.filter((r) => r.won).length;

    // Streak
    const sorted = [...rows].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );
    let curStreak = 0;
    let maxStreak = 0;
    let curType: "win" | "loss" | null = null;
    for (const r of sorted) {
      const type = r.won ? "win" : "loss";
      if (type === curType) {
        curStreak++;
        if (type === "win" && curStreak > maxStreak) maxStreak = curStreak;
      } else {
        curStreak = 1;
        curType = type;
      }
    }

    const last10 = rows.slice(-10).map((r) => (r.won ? "✅" : "❌")).join("");

    await ctx.reply(
      `📊 *Your Stats*\n` +
        `━━━━━━━━━━━━━━━━━━\n\n` +
        `📋 Total: *${total}*  ✅ Win: *${wins}*  ❌ Loss: *${losses}*\n` +
        `🏆 Overall Win Rate: *${pct(wins)}%*\n\n` +
        `*Per Level:*\n` +
        `1️⃣ Level 1: ${lvl1Wins}/${lvl1.length} wins (${lvl1.length > 0 ? ((lvl1Wins / lvl1.length) * 100).toFixed(1) : 0}%)\n` +
        `2️⃣ Level 2: ${lvl2Wins}/${lvl2.length} wins (${lvl2.length > 0 ? ((lvl2Wins / lvl2.length) * 100).toFixed(1) : 0}%)\n` +
        `3️⃣ Level 3: ${lvl3Wins}/${lvl3.length} wins (${lvl3.length > 0 ? ((lvl3Wins / lvl3.length) * 100).toFixed(1) : 0}%)\n\n` +
        `🔥 Best Win Streak: *${maxStreak}*\n` +
        `📈 Last 10: ${last10}`,
      { parse_mode: "Markdown", ...mainMenuKeyboard() }
    );
  } catch (err) {
    logger.error({ err }, "Error fetching stats");
    ctx.reply("❌ Error fetching stats.");
  }
});

bot.hears("🕐 Recent", async (ctx) => {
  const userId = ctx.from.id;
  try {
    const rows = await db
      .select()
      .from(predictionsTable)
      .where(eq(predictionsTable.telegramUserId, userId))
      .orderBy(desc(predictionsTable.createdAt))
      .limit(10);

    if (rows.length === 0) {
      return ctx.reply(
        "🕐 No predictions yet. Tap 🔮 *Predict* to get started!",
        { parse_mode: "Markdown", ...mainMenuKeyboard() }
      );
    }

    let msg = `🕐 *Last ${rows.length} Predictions*\n━━━━━━━━━━━━━━━━━━\n\n`;

    for (const r of rows) {
      const hasResult = r.won !== null;
      const status = !hasResult ? "⏳" : r.won ? "✅ WIN" : "❌ LOSS";
      const lvlLabel = levelBadge(r.level);

      msg += `${lvlLabel} — ${status}\n`;
      msg += `  🎨 ${colorEmoji(r.predColor as WingoColor)} *${r.predColor}* #${r.predNumber}`;

      if (hasResult) {
        msg += ` → 🎲 ${r.actualNumber} ${colorEmoji(r.actualColor as WingoColor)}${r.actualColor}`;
      }
      msg += "\n\n";
    }

    await ctx.reply(msg, { parse_mode: "Markdown", ...mainMenuKeyboard() });
  } catch (err) {
    logger.error({ err }, "Error fetching recent.");
    ctx.reply("❌ Error fetching recent predictions.");
  }
});

bot.hears("📈 Analysis", async (ctx) => {
  try {
    const recentNumbers = await getRecentNumbers(30);

    if (recentNumbers.length < 5) {
      return ctx.reply(
        "📈 Not enough data yet. Enter at least 5 results first!",
        { parse_mode: "Markdown", ...mainMenuKeyboard() }
      );
    }

    const recentResults = buildRecentResults(recentNumbers);
    const freq = getColorFrequency(recentResults);
    const total = recentResults.length;
    const pct = (n: number) => ((n / total) * 100).toFixed(1);

    const last10 = recentNumbers
      .slice(-10)
      .map((n) => {
        const r = getWingoResult(n);
        return `${colorEmoji(r.mixedColors[0]!)}${n}`;
      })
      .join(" ");

    const streak = (() => {
      const last = recentResults[recentResults.length - 1]!;
      const sc = last.mixedColors[0]!;
      let len = 1;
      for (let i = recentResults.length - 2; i >= 0; i--) {
        if (recentResults[i]!.mixedColors.includes(sc)) len++;
        else break;
      }
      return { color: sc, len };
    })();

    const bigCnt = recentResults.filter((r) => r.size === "Big").length;
    const smallCnt = total - bigCnt;
    const pred1 = predictLevel1(recentResults);

    await ctx.reply(
      `📈 *Pattern Analysis* (last ${total} rounds)\n` +
        `━━━━━━━━━━━━━━━━━━\n\n` +
        `🎨 *Color Frequency:*\n` +
        `🔴 Red: ${freq.Red} (${pct(freq.Red)}%)\n` +
        `🟢 Green: ${freq.Green} (${pct(freq.Green)}%)\n` +
        `🟣 Violet: ${freq.Violet} (${pct(freq.Violet)}%)\n\n` +
        `📏 *Big / Small:*\n` +
        `🔼 Big (5–9): ${bigCnt} | 🔽 Small (0–4): ${smallCnt}\n\n` +
        `🔥 *Current Streak:* ${streak.len}× ${colorEmoji(streak.color as WingoColor)} ${streak.color}\n\n` +
        `🕐 *Last 10:*\n${last10}\n\n` +
        `🧠 *Level 1 Prediction:*\n` +
        `${colorEmoji(pred1.color)} *${pred1.color}* #${pred1.number}\n` +
        `_${pred1.strategy}_`,
      { parse_mode: "Markdown", ...mainMenuKeyboard() }
    );
  } catch (err) {
    logger.error({ err }, "Error in analysis");
    ctx.reply("❌ Error generating analysis.");
  }
});

bot.command("result", async (ctx) => {
  const args = ctx.message.text.split(" ").slice(1);
  const numStr = args[0];
  if (!numStr || isNaN(parseInt(numStr))) {
    return ctx.reply("🎲 *Enter the result number:*", {
      parse_mode: "Markdown",
      ...numberKeyboard(),
    });
  }
  const num = parseInt(numStr);
  if (num < 0 || num > 9) return ctx.reply("❌ Number must be 0–9");
  await handleResult(ctx.from.id, num, (msg, extra) => ctx.reply(msg, extra));
});

bot.on("text", (ctx) =>
  ctx.reply("Use the menu buttons below 👇", mainMenuKeyboard())
);

export async function startBot() {
  try {
    await bot.launch();
    logger.info("Telegram bot started successfully");
  } catch (err) {
    logger.error({ err }, "Failed to start Telegram bot");
    throw err;
  }
}

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));

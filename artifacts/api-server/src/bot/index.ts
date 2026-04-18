import { Telegraf, Markup } from "telegraf";
import { db } from "@workspace/db";
import {
  predictionsTable,
  wingoResultsCache,
  userSettingsTable,
} from "@workspace/db";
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

async function getUserSettings(userId: number) {
  const rows = await db
    .select()
    .from(userSettingsTable)
    .where(eq(userSettingsTable.telegramUserId, userId))
    .limit(1);
  return rows[0] ?? { baseBet: 10, currency: "₹" };
}

async function saveUserSettings(
  userId: number,
  username: string,
  baseBet: number,
  currency: string
) {
  await db
    .insert(userSettingsTable)
    .values({ telegramUserId: userId, telegramUsername: username, baseBet, currency })
    .onConflictDoUpdate({
      target: userSettingsTable.telegramUserId,
      set: { baseBet, currency, updatedAt: new Date() },
    });
}

// ── Martingale Calculator ──────────────────────────────────────────────────
// Wingo color bet pays 2x (net profit = 1x stake)
// Level 1: bet B, profit = +B on win
// Level 2: bet 2B to recover B loss + profit B
// Level 3: bet 4B to recover 3B loss + profit B

function martingale(baseBet: number, level: number): number {
  return baseBet * Math.pow(2, level - 1);
}

function martingaleBlock(
  baseBet: number,
  currency: string,
  currentLevel: number
): string {
  const b1 = martingale(baseBet, 1);
  const b2 = martingale(baseBet, 2);
  const b3 = martingale(baseBet, 3);
  const totalRisk = b1 + b2 + b3;

  const mark = (lvl: number) => (lvl === currentLevel ? "👉" : "  ");

  return (
    `\n💰 *Martingale Bet Plan:*\n` +
    `${mark(1)} 1️⃣ Level 1: *${currency}${b1}*\n` +
    `${mark(2)} 2️⃣ Level 2: *${currency}${b2}* _(if L1 loses)_\n` +
    `${mark(3)} 3️⃣ Level 3: *${currency}${b3}* _(if L2 loses)_\n` +
    `💡 _Max risk: ${currency}${totalRisk} | Profit at any level: ${currency}${baseBet}_`
  );
}

async function getUserState(userId: number): Promise<{
  nextLevel: number;
  cycleId: string;
  lastPred: typeof predictionsTable.$inferSelect | null;
  cycleHistory: typeof predictionsTable.$inferSelect[];
}> {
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

  if (lastPred.won === null) {
    return {
      nextLevel: lastPred.level,
      cycleId: lastPred.cycleId,
      lastPred,
      cycleHistory: recent.filter((r) => r.cycleId === lastPred.cycleId),
    };
  }

  if (lastPred.won === true) {
    return {
      nextLevel: 1,
      cycleId: crypto.randomUUID(),
      lastPred,
      cycleHistory: [],
    };
  }

  const nextLevel = lastPred.level >= 3 ? 1 : lastPred.level + 1;
  const cycleId = nextLevel === 1 ? crypto.randomUUID() : lastPred.cycleId;
  const cycleHistory = recent.filter((r) => r.cycleId === lastPred.cycleId);

  return { nextLevel, cycleId, lastPred, cycleHistory };
}

function mainMenuKeyboard() {
  return Markup.keyboard([
    ["🔮 Predict", "✅ Enter Result"],
    ["📊 Stats", "🕐 Recent"],
    ["📈 Analysis", "💰 Set Bet"],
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

function betAmountKeyboard(currency: string) {
  const amounts = [10, 20, 50, 100, 200, 500, 1000];
  const rows = [];
  for (let i = 0; i < amounts.length; i += 4) {
    rows.push(
      amounts.slice(i, i + 4).map((a) =>
        Markup.button.callback(`${currency}${a}`, `bet_${a}`)
      )
    );
  }
  return Markup.inlineKeyboard(rows);
}

function levelBadge(level: number): string {
  if (level === 1) return "1️⃣ Level 1";
  if (level === 2) return "2️⃣ Level 2";
  return "3️⃣ Level 3";
}

function levelWarning(level: number): string {
  if (level === 1) return "";
  if (level === 2) return "\n⚠️ _Level 1 lost — recovery bet (2×)_";
  return "\n🚨 _Level 1 & 2 lost — final bet (4×)_";
}

// ── Bot Commands ────────────────────────────────────────────────────────────

bot.start((ctx) => {
  const name = ctx.from.first_name ?? "there";
  ctx.reply(
    `👋 Welcome, *${name}*!\n\n` +
      `I'm your *Wingo 3-Level Predictor* 🎯\n\n` +
      `I use pattern analysis to give you predictions across *3 levels* with a *Martingale bet plan* so you always recover losses and profit:\n\n` +
      `1️⃣ *Level 1* — First prediction + base bet\n` +
      `2️⃣ *Level 2* — If L1 loses, recovery bet (2×)\n` +
      `3️⃣ *Level 3* — If L2 loses, final bet (4×)\n` +
      `✅ *Win at any level = profit on your base bet*\n\n` +
      `*How to use:*\n` +
      `1️⃣ Tap 💰 *Set Bet* — choose your base bet amount\n` +
      `2️⃣ Tap 🔮 *Predict* — get color + exact bet amount\n` +
      `3️⃣ After result, tap ✅ *Enter Result* (0–9)\n` +
      `4️⃣ Bot tells you win/loss and next bet\n\n` +
      `_Start with_ 💰 *Set Bet* _to configure your amount!_`,
    { parse_mode: "Markdown", ...mainMenuKeyboard() }
  );
});

bot.help((ctx) => {
  ctx.reply(
    `*🤖 Wingo 3-Level Predictor — Help*\n\n` +
      `🔮 *Predict* — Color prediction + Martingale bet amount\n` +
      `✅ *Enter Result* — Submit Wingo result (0–9)\n` +
      `💰 *Set Bet* — Set your base bet amount\n` +
      `📊 *Stats* — Win rates by level\n` +
      `🕐 *Recent* — Last 10 predictions\n` +
      `📈 *Analysis* — Pattern analysis\n\n` +
      `*Martingale Bet Plan:*\n` +
      `Level 1: Bet B → win = profit +B\n` +
      `Level 2: Bet 2B → win = recover L1 loss + profit B\n` +
      `Level 3: Bet 4B → win = recover all losses + profit B\n\n` +
      `*Color Rules:*\n` +
      `🔴 Red: 2, 4, 6, 8 | 🟢 Green: 1, 3, 7, 9\n` +
      `🟣 Violet: 0 (Red+Violet), 5 (Green+Violet)`,
    { parse_mode: "Markdown", ...mainMenuKeyboard() }
  );
});

// ── Set Bet ─────────────────────────────────────────────────────────────────

bot.hears("💰 Set Bet", async (ctx) => {
  const settings = await getUserSettings(ctx.from.id);
  ctx.reply(
    `💰 *Set Your Base Bet*\n\n` +
      `Current: *${settings.currency}${settings.baseBet}*\n\n` +
      `Choose an amount (Martingale auto-calculates Level 2 & 3):\n` +
      `_Level 1: Base | Level 2: 2× | Level 3: 4×_`,
    { parse_mode: "Markdown", ...betAmountKeyboard(settings.currency) }
  );
});

for (const amount of [10, 20, 50, 100, 200, 500, 1000]) {
  bot.action(`bet_${amount}`, async (ctx) => {
    const userId = ctx.from.id;
    const username = ctx.from.username ?? ctx.from.first_name ?? "";
    const settings = await getUserSettings(userId);
    await saveUserSettings(userId, username, amount, settings.currency);
    await ctx.answerCbQuery(`✅ Base bet set to ${settings.currency}${amount}`);
    await ctx.editMessageText(
      `✅ *Base Bet Set!*\n\n` +
        `💰 *Base Bet:* ${settings.currency}${amount}\n\n` +
        `*Your Martingale Plan:*\n` +
        `1️⃣ Level 1: ${settings.currency}${amount}\n` +
        `2️⃣ Level 2: ${settings.currency}${amount * 2} _(if L1 loses)_\n` +
        `3️⃣ Level 3: ${settings.currency}${amount * 4} _(if L2 loses)_\n\n` +
        `💡 _Max risk: ${settings.currency}${amount * 7} | Profit: ${settings.currency}${amount} at any level_\n\n` +
        `_Now tap_ 🔮 *Predict* _to get your first prediction!_`,
      { parse_mode: "Markdown" }
    );
  });
}

bot.command("setbet", async (ctx) => {
  const parts = ctx.message.text.split(" ");
  const amount = parseInt(parts[1] ?? "");
  if (isNaN(amount) || amount < 1) {
    return ctx.reply(
      "Usage: /setbet <amount>\nExample: /setbet 100",
      mainMenuKeyboard()
    );
  }
  const userId = ctx.from.id;
  const username = ctx.from.username ?? ctx.from.first_name ?? "";
  const settings = await getUserSettings(userId);
  await saveUserSettings(userId, username, amount, settings.currency);
  ctx.reply(
    `✅ Base bet set to *${settings.currency}${amount}*\n\n` +
      `Plan: L1 = ${settings.currency}${amount} | L2 = ${settings.currency}${amount * 2} | L3 = ${settings.currency}${amount * 4}`,
    { parse_mode: "Markdown", ...mainMenuKeyboard() }
  );
});

// ── Predict ──────────────────────────────────────────────────────────────────

bot.hears("🔮 Predict", async (ctx) => {
  const userId = ctx.from.id;
  const username = ctx.from.username ?? ctx.from.first_name ?? "User";

  try {
    const [{ nextLevel, cycleId, cycleHistory }, recentNumbers, settings] =
      await Promise.all([
        getUserState(userId),
        getRecentNumbers(40),
        getUserSettings(userId),
      ]);

    const recentResults = buildRecentResults(recentNumbers);

    let pred;
    if (nextLevel === 1) {
      pred = predictLevel1(recentResults);
    } else if (nextLevel === 2) {
      const level1ActualColor =
        (cycleHistory.find((r) => r.level === 1)?.actualColor as WingoColor) ??
        "Green";
      pred = predictLevel2(recentResults, level1ActualColor);
    } else {
      const level2ActualColor =
        (cycleHistory.find((r) => r.level === 2)?.actualColor as WingoColor) ??
        "Red";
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

    const last5 = recentResults
      .slice(-5)
      .map((r) => colorEmoji(r.mixedColors[0]!))
      .join(" ");

    const currentBet = martingale(settings.baseBet, nextLevel);

    const msg =
      `🎯 *${levelBadge(nextLevel)} Prediction*\n` +
      `━━━━━━━━━━━━━━━━━━\n\n` +
      `🎨 *Color:* ${colorEmoji(pred.color)} *${pred.color}*\n` +
      `🔢 *Number:* #${pred.number}\n\n` +
      `🧠 *Strategy:* ${pred.strategy}\n` +
      `📈 *Confidence:* ${pred.confidence}\n` +
      `🕐 *Last 5:* ${last5 || "—"}\n` +
      levelWarning(nextLevel) +
      `\n` +
      martingaleBlock(settings.baseBet, settings.currency, nextLevel) +
      `\n\n👉 *Bet NOW: ${settings.currency}${currentBet}* on ${colorEmoji(pred.color)} *${pred.color}*\n` +
      `\n_After the round, tap_ ✅ *Enter Result*`;

    await ctx.reply(msg, { parse_mode: "Markdown", ...mainMenuKeyboard() });
  } catch (err) {
    logger.error({ err }, "Error generating prediction");
    ctx.reply("❌ Error. Please try again.");
  }
});

// ── Enter Result ─────────────────────────────────────────────────────────────

bot.hears("✅ Enter Result", (ctx) => {
  ctx.reply("🎲 *What was the Wingo result?*\nTap the number (0–9):", {
    parse_mode: "Markdown",
    ...numberKeyboard(),
  });
});

async function handleResult(
  userId: number,
  actualNum: number,
  replyFn: (msg: string, extra?: any) => Promise<any>
) {
  const actualResult = getWingoResult(actualNum);
  await saveToCache(actualNum);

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

  const settings = await getUserSettings(userId);

  if (pending.length === 0) {
    await replyFn(
      `✅ *Result saved:* ${actualNum} — ${colorEmoji(actualResult.color as WingoColor)} *${actualResult.color}*\n\n` +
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

  const thisBet = martingale(settings.baseBet, pred.level);
  const banner = won ? "🏆 *WIN!*" : "❌ *LOSS*";
  const colorCheck = won
    ? `✅ *${pred.predColor}* was correct!`
    : `❌ *${pred.predColor}* was wrong. Result: ${colorEmoji(actualResult.color as WingoColor)} *${actualResult.color}*`;

  let msg =
    `${banner} — ${levelBadge(pred.level)}\n` +
    `━━━━━━━━━━━━━━━━━━\n\n` +
    `🎲 *Result:* \`${actualNum}\` ${colorEmoji(actualResult.color as WingoColor)} *${actualResult.color}*\n` +
    `🎯 *Prediction:* ${colorEmoji(pred.predColor as WingoColor)} *${pred.predColor}* #${pred.predNumber}\n` +
    `${colorCheck}\n`;

  if (won && exactNum) {
    msg += `🎯 *EXACT NUMBER HIT! Maximum payout!*\n`;
  }

  if (won) {
    const profit = settings.baseBet;
    msg +=
      `\n💰 *Bet:* ${settings.currency}${thisBet} → 💵 *Profit: +${settings.currency}${profit}*\n` +
      `🔄 *Cycle complete! Reset to Level 1*\n` +
      `\n_Tap_ 🔮 *Predict* _for next round_`;
  } else {
    if (pred.level < 3) {
      const nextBet = martingale(settings.baseBet, pred.level + 1);
      msg +=
        `\n💰 *Bet:* ${settings.currency}${thisBet} → ❌ *Lost*\n` +
        `⬆️ *Move to ${levelBadge(pred.level + 1)} — Bet: ${settings.currency}${nextBet}*\n` +
        `\n_Tap_ 🔮 *Predict* _for Level ${pred.level + 1}_`;
    } else {
      msg +=
        `\n💰 *Bet:* ${settings.currency}${thisBet} → ❌ *Lost*\n` +
        `🔄 *All 3 levels used — resetting to Level 1*\n` +
        `\n_Tap_ 🔮 *Predict* _for next cycle_`;
    }
  }

  await replyFn(msg, { parse_mode: "Markdown", ...mainMenuKeyboard() });
}

for (let i = 0; i <= 9; i++) {
  bot.action(`num_${i}`, async (ctx) => {
    await ctx.answerCbQuery(`Result: ${i}`);
    await ctx.editMessageText(`✅ Result entered: *${i}*`, {
      parse_mode: "Markdown",
    });
    await handleResult(ctx.from.id, i, (msg, extra) => ctx.reply(msg, extra));
  });
}

// ── Stats ────────────────────────────────────────────────────────────────────

bot.hears("📊 Stats", async (ctx) => {
  const userId = ctx.from.id;
  try {
    const [rows, settings] = await Promise.all([
      db
        .select()
        .from(predictionsTable)
        .where(
          and(
            eq(predictionsTable.telegramUserId, userId),
            sql`${predictionsTable.won} IS NOT NULL`
          )
        ),
      getUserSettings(userId),
    ]);

    if (rows.length === 0) {
      return ctx.reply(
        "📊 No completed predictions yet.\nTap 💰 *Set Bet* then 🔮 *Predict* to start!",
        { parse_mode: "Markdown", ...mainMenuKeyboard() }
      );
    }

    const total = rows.length;
    const wins = rows.filter((r) => r.won).length;
    const losses = total - wins;
    const pct = (n: number, d: number) =>
      d === 0 ? "0.0" : ((n / d) * 100).toFixed(1);

    const lvl1 = rows.filter((r) => r.level === 1);
    const lvl2 = rows.filter((r) => r.level === 2);
    const lvl3 = rows.filter((r) => r.level === 3);
    const lvl1Wins = lvl1.filter((r) => r.won).length;
    const lvl2Wins = lvl2.filter((r) => r.won).length;
    const lvl3Wins = lvl3.filter((r) => r.won).length;

    // Streak calculation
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

    // P&L estimate using Martingale
    let pnl = 0;
    for (const r of rows) {
      const bet = martingale(settings.baseBet, r.level);
      pnl += r.won ? settings.baseBet : -bet;
    }

    const last10 = rows
      .slice(-10)
      .map((r) => (r.won ? "✅" : "❌"))
      .join("");

    await ctx.reply(
      `📊 *Your Stats*\n` +
        `━━━━━━━━━━━━━━━━━━\n\n` +
        `📋 Total: *${total}*  ✅ Win: *${wins}*  ❌ Loss: *${losses}*\n` +
        `🏆 Overall Win Rate: *${pct(wins, total)}%*\n\n` +
        `*Per Level:*\n` +
        `1️⃣ Level 1: ${lvl1Wins}/${lvl1.length} (${pct(lvl1Wins, lvl1.length)}%)\n` +
        `2️⃣ Level 2: ${lvl2Wins}/${lvl2.length} (${pct(lvl2Wins, lvl2.length)}%)\n` +
        `3️⃣ Level 3: ${lvl3Wins}/${lvl3.length} (${pct(lvl3Wins, lvl3.length)}%)\n\n` +
        `🔥 Best Win Streak: *${maxStreak}*\n` +
        `📈 Last 10: ${last10}\n\n` +
        `💰 *Est. P&L* (base ${settings.currency}${settings.baseBet}): ` +
        `*${pnl >= 0 ? "+" : ""}${settings.currency}${pnl}*`,
      { parse_mode: "Markdown", ...mainMenuKeyboard() }
    );
  } catch (err) {
    logger.error({ err }, "Error fetching stats");
    ctx.reply("❌ Error fetching stats.");
  }
});

// ── Recent ───────────────────────────────────────────────────────────────────

bot.hears("🕐 Recent", async (ctx) => {
  const userId = ctx.from.id;
  try {
    const [rows, settings] = await Promise.all([
      db
        .select()
        .from(predictionsTable)
        .where(eq(predictionsTable.telegramUserId, userId))
        .orderBy(desc(predictionsTable.createdAt))
        .limit(10),
      getUserSettings(userId),
    ]);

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
      const bet = martingale(settings.baseBet, r.level);

      msg += `${levelBadge(r.level)} — ${status}\n`;
      msg += `  ${colorEmoji(r.predColor as WingoColor)} *${r.predColor}* #${r.predNumber} | Bet: ${settings.currency}${bet}`;

      if (hasResult) {
        msg += ` → 🎲 ${r.actualNumber} ${colorEmoji(r.actualColor as WingoColor)}`;
      }
      msg += "\n\n";
    }

    await ctx.reply(msg, { parse_mode: "Markdown", ...mainMenuKeyboard() });
  } catch (err) {
    logger.error({ err }, "Error fetching recent.");
    ctx.reply("❌ Error fetching recent predictions.");
  }
});

// ── Analysis ─────────────────────────────────────────────────────────────────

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

import { Telegraf, Markup } from "telegraf";
import { db } from "@workspace/db";
import { predictionsTable, wingoResultsCache } from "@workspace/db";
import { desc, eq, and, sql } from "drizzle-orm";
import { generatePrediction, buildRecentResults } from "./predictor.js";
import {
  getWingoResult,
  getColorFrequency,
  colorEmoji,
  sizeEmoji,
  checkColorWin,
  WingoColor,
} from "./wingo.js";
import { logger } from "../lib/logger.js";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");

export const bot = new Telegraf(token);

async function getRecentNumbers(limit = 30): Promise<number[]> {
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

function mainMenuKeyboard() {
  return Markup.keyboard([
    ["🔮 Predict", "✅ Enter Result"],
    ["📊 Stats", "🕐 Recent"],
    ["📈 Analysis"],
  ]).resize();
}

async function handleResultNumber(
  userId: number,
  actualNum: number,
  replyFn: (msg: string, extra?: any) => Promise<any>
) {
  const actualResult = getWingoResult(actualNum);

  await saveToCache(actualNum);

  const lastPred = await db
    .select()
    .from(predictionsTable)
    .where(
      and(
        eq(predictionsTable.telegramUserId, userId),
        sql`${predictionsTable.actualNumber} IS NULL`
      )
    )
    .orderBy(desc(predictionsTable.createdAt))
    .limit(1);

  if (lastPred.length === 0) {
    await replyFn(
      `✅ *Result recorded:* ${actualNum} — ${colorEmoji(actualResult.color as WingoColor)} *${actualResult.color}* | ${sizeEmoji(actualResult.size as "Big" | "Small")}\n\n` +
        `_No pending prediction found. Use_ 🔮 *Predict* _first!_`,
      { parse_mode: "Markdown", ...mainMenuKeyboard() }
    );
    return;
  }

  const pred = lastPred[0]!;
  const wonLevel1 = checkColorWin(pred.pred1Color as WingoColor, actualResult);
  const wonLevel2 = checkColorWin(pred.pred2Color as WingoColor, actualResult);
  const wonLevel3 = checkColorWin(pred.pred3Color as WingoColor, actualResult);
  const anyWon = wonLevel1 || wonLevel2 || wonLevel3;

  const wonLevel1Num = pred.pred1Number === actualNum;
  const wonLevel2Num = pred.pred2Number === actualNum;
  const wonLevel3Num = pred.pred3Number === actualNum;

  await db
    .update(predictionsTable)
    .set({
      actualNumber: actualNum,
      actualColor: actualResult.color,
      actualSize: actualResult.size,
      wonLevel1,
      wonLevel2,
      wonLevel3,
      anyWon,
      period: Date.now().toString(),
    })
    .where(eq(predictionsTable.id, pred.id));

  const banner = anyWon ? "🏆 *WIN DETECTED!*" : "❌ *LOSS DETECTED*";

  const l1Icon = wonLevel1 ? "✅" : "❌";
  const l2Icon = wonLevel2 ? "✅" : "❌";
  const l3Icon = wonLevel3 ? "✅" : "❌";
  const numHit1 = wonLevel1Num ? " 🎯 *EXACT NUMBER!*" : "";
  const numHit2 = wonLevel2Num ? " 🎯 *EXACT NUMBER!*" : "";
  const numHit3 = wonLevel3Num ? " 🎯 *EXACT NUMBER!*" : "";

  const winningLevels: string[] = [];
  if (wonLevel1) winningLevels.push("Level 1");
  if (wonLevel2) winningLevels.push("Level 2");
  if (wonLevel3) winningLevels.push("Level 3");

  let msg =
    `${banner}\n` +
    `━━━━━━━━━━━━━━━━━━\n\n` +
    `🎲 *Actual Result:* \`${actualNum}\` — ${colorEmoji(actualResult.color as WingoColor)} *${actualResult.color}* | ${sizeEmoji(actualResult.size as "Big" | "Small")}\n\n` +
    `*Prediction Check:*\n` +
    `${l1Icon} Level 1: ${colorEmoji(pred.pred1Color as WingoColor)} *${pred.pred1Color}* #${pred.pred1Number}${numHit1}\n` +
    `${l2Icon} Level 2: ${colorEmoji(pred.pred2Color as WingoColor)} *${pred.pred2Color}* #${pred.pred2Number}${numHit2}\n` +
    `${l3Icon} Level 3: ${colorEmoji(pred.pred3Color as WingoColor)} *${pred.pred3Color}* #${pred.pred3Number}${numHit3}\n\n`;

  if (anyWon) {
    msg += `🎉 *Won on:* ${winningLevels.join(", ")}\n\n`;
  } else {
    msg += `📊 _Better luck next round! History updated._\n\n`;
  }

  msg += `_Tap_ 🔮 *Predict* _for the next round._`;

  await replyFn(msg, { parse_mode: "Markdown", ...mainMenuKeyboard() });
}

bot.start((ctx) => {
  const name = ctx.from.first_name ?? "there";
  ctx.reply(
    `👋 Welcome, *${name}*!\n\n` +
      `I'm your *Wingo 3-Level Color Predictor* 🎯\n\n` +
      `I analyze past results and give you *3 color predictions* per round — if any level matches the result, that level *wins!*\n\n` +
      `*How to use:*\n` +
      `1️⃣ Tap 🔮 *Predict* before each round\n` +
      `2️⃣ After the round, tap ✅ *Enter Result* and select the number (0–9)\n` +
      `3️⃣ I'll *automatically detect win/loss* on all 3 levels\n\n` +
      `_The more results you enter, the smarter my predictions get!_`,
    { parse_mode: "Markdown", ...mainMenuKeyboard() }
  );
});

bot.help((ctx) => {
  ctx.reply(
    `*🤖 Wingo Predictor — Help*\n\n` +
      `🔮 *Predict* — Generate a 3-level color prediction\n` +
      `✅ *Enter Result* — Tap number buttons (0–9) to submit Wingo result\n` +
      `📊 *Stats* — Your win rates per level\n` +
      `🕐 *Recent* — Last 10 predictions & outcomes\n` +
      `📈 *Analysis* — Pattern analysis of recent results\n\n` +
      `*Color Rules (Wingo):*\n` +
      `🔴 Red = 2, 4, 6, 8\n` +
      `🟢 Green = 1, 3, 7, 9\n` +
      `🟣 Violet = 0 (Red+Violet), 5 (Green+Violet)\n\n` +
      `*3-Level Win:*\n` +
      `If *any* level's color matches → that level WINS!\n` +
      `Violet bets (0 or 5) win for both Red and Green predictions!`,
    { parse_mode: "Markdown", ...mainMenuKeyboard() }
  );
});

bot.hears("🔮 Predict", async (ctx) => {
  const userId = ctx.from.id;
  const username = ctx.from.username ?? ctx.from.first_name ?? "User";

  try {
    const recentNumbers = await getRecentNumbers(30);
    const recentResults = buildRecentResults(recentNumbers);
    const prediction = generatePrediction(recentResults);

    const record = await db
      .insert(predictionsTable)
      .values({
        telegramUserId: userId,
        telegramUsername: username,
        pred1Color: prediction.level1.color,
        pred1Number: prediction.level1.number,
        pred2Color: prediction.level2.color,
        pred2Number: prediction.level2.number,
        pred3Color: prediction.level3.color,
        pred3Number: prediction.level3.number,
      })
      .returning({ id: predictionsTable.id });

    const predId = record[0]?.id;

    const trendStr = recentResults.length >= 5 ? (() => {
      const last5 = recentResults.slice(-5).map((r) => colorEmoji(r.mixedColors[0]!));
      return `📉 Last 5: ${last5.join(" ")}`;
    })() : "";

    const msg =
      `🎯 *3-Level Wingo Prediction* #${predId}\n` +
      `━━━━━━━━━━━━━━━━━━\n\n` +
      `🥇 *Level 1* — ${colorEmoji(prediction.level1.color as WingoColor)} *${prediction.level1.color}* | Number: *${prediction.level1.number}*\n` +
      `🥈 *Level 2* — ${colorEmoji(prediction.level2.color as WingoColor)} *${prediction.level2.color}* | Number: *${prediction.level2.number}*\n` +
      `🥉 *Level 3* — ${colorEmoji(prediction.level3.color as WingoColor)} *${prediction.level3.color}* | Number: *${prediction.level3.number}*\n\n` +
      `📈 *Confidence:* ${prediction.confidence}\n` +
      `🧠 *Strategy:* ${prediction.strategyUsed}\n` +
      (trendStr ? `${trendStr}\n\n` : "\n") +
      `_After the round, tap_ ✅ *Enter Result*`;

    await ctx.reply(msg, { parse_mode: "Markdown", ...mainMenuKeyboard() });
  } catch (err) {
    logger.error({ err }, "Error generating prediction");
    ctx.reply("❌ Error. Please try again.");
  }
});

bot.hears("✅ Enter Result", (ctx) => {
  ctx.reply(
    "🎲 *What was the result?*\nTap the number (0–9):",
    { parse_mode: "Markdown", ...numberKeyboard() }
  );
});

for (let i = 0; i <= 9; i++) {
  bot.action(`num_${i}`, async (ctx) => {
    await ctx.answerCbQuery(`Result: ${i}`);
    await ctx.editMessageText(`✅ Result entered: *${i}*`, { parse_mode: "Markdown" });
    await handleResultNumber(
      ctx.from.id,
      i,
      (msg, extra) => ctx.reply(msg, extra)
    );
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
          sql`${predictionsTable.actualNumber} IS NOT NULL`
        )
      );

    if (rows.length === 0) {
      return ctx.reply(
        "📊 No completed predictions yet.\nTap 🔮 *Predict* then ✅ *Enter Result* to start!",
        { parse_mode: "Markdown", ...mainMenuKeyboard() }
      );
    }

    const total = rows.length;
    const anyWins = rows.filter((r) => r.anyWon).length;
    const lvl1Wins = rows.filter((r) => r.wonLevel1).length;
    const lvl2Wins = rows.filter((r) => r.wonLevel2).length;
    const lvl3Wins = rows.filter((r) => r.wonLevel3).length;
    const pct = (n: number) => ((n / total) * 100).toFixed(1);

    const streak = (() => {
      const sorted = [...rows].sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      );
      let currentStreak = 0;
      let maxStreak = 0;
      for (const r of sorted) {
        if (r.anyWon) {
          currentStreak++;
          if (currentStreak > maxStreak) maxStreak = currentStreak;
        } else {
          currentStreak = 0;
        }
      }
      return { current: currentStreak, max: maxStreak };
    })();

    const last10 = rows.slice(-10);
    const recentBar = last10
      .map((r) => (r.anyWon ? "✅" : "❌"))
      .join("");

    await ctx.reply(
      `📊 *Your Prediction Stats*\n` +
        `━━━━━━━━━━━━━━━━━━\n\n` +
        `📋 *Total:* ${total} predictions\n` +
        `🏆 *Won:* ${anyWins} / ${total} *(${pct(anyWins)}%)*\n` +
        `❌ *Lost:* ${total - anyWins} / ${total} (${(100 - parseFloat(pct(anyWins))).toFixed(1)}%)\n\n` +
        `*Per Level Win Rate:*\n` +
        `🥇 Level 1: ${lvl1Wins}/${total} (${pct(lvl1Wins)}%)\n` +
        `🥈 Level 2: ${lvl2Wins}/${total} (${pct(lvl2Wins)}%)\n` +
        `🥉 Level 3: ${lvl3Wins}/${total} (${pct(lvl3Wins)}%)\n\n` +
        `🔥 *Best Win Streak:* ${streak.max}\n` +
        `📈 *Current Streak:* ${streak.current} wins in a row\n\n` +
        `🕐 *Last ${last10.length} results:*\n${recentBar}`,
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
      const hasResult = r.actualNumber !== null;
      const status = !hasResult ? "⏳" : r.anyWon ? "✅ WIN" : "❌ LOSS";
      const lvl1 = hasResult ? (r.wonLevel1 ? "✅" : "❌") : "·";
      const lvl2 = hasResult ? (r.wonLevel2 ? "✅" : "❌") : "·";
      const lvl3 = hasResult ? (r.wonLevel3 ? "✅" : "❌") : "·";

      msg += `*#${r.id}* ${status}\n`;
      msg +=
        `  ${lvl1}L1:${colorEmoji(r.pred1Color as WingoColor)}${r.pred1Color[0]}·${r.pred1Number}  ` +
        `${lvl2}L2:${colorEmoji(r.pred2Color as WingoColor)}${r.pred2Color[0]}·${r.pred2Number}  ` +
        `${lvl3}L3:${colorEmoji(r.pred3Color as WingoColor)}${r.pred3Color[0]}·${r.pred3Number}\n`;

      if (hasResult) {
        msg += `  🎲 Actual: *${r.actualNumber}* ${colorEmoji(r.actualColor as WingoColor)}*${r.actualColor}*\n`;
      }
      msg += "\n";
    }

    await ctx.reply(msg, { parse_mode: "Markdown", ...mainMenuKeyboard() });
  } catch (err) {
    logger.error({ err }, "Error fetching recent predictions");
    ctx.reply("❌ Error fetching recent predictions.");
  }
});

bot.hears("📈 Analysis", async (ctx) => {
  try {
    const recentNumbers = await getRecentNumbers(30);

    if (recentNumbers.length < 5) {
      return ctx.reply(
        "📈 Not enough data yet.\nEnter at least 5 results to see analysis!",
        { parse_mode: "Markdown", ...mainMenuKeyboard() }
      );
    }

    const recentResults = buildRecentResults(recentNumbers);
    const freq = getColorFrequency(recentResults);
    const total = recentResults.length;
    const pct = (n: number) => ((n / total) * 100).toFixed(1);

    const last10nums = recentNumbers.slice(-10);
    const last10colors = last10nums
      .map((n) => {
        const r = getWingoResult(n);
        return `${colorEmoji(r.mixedColors[0]!)}${n}`;
      })
      .join(" ");

    const bigCount = recentResults.filter((r) => r.size === "Big").length;
    const smallCount = recentResults.filter((r) => r.size === "Small").length;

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

    const evenCount = recentNumbers.filter((n) => n % 2 === 0).length;
    const oddCount = recentNumbers.filter((n) => n % 2 !== 0).length;

    const prediction = generatePrediction(recentResults);

    await ctx.reply(
      `📈 *Wingo Result Analysis* (last ${total} rounds)\n` +
        `━━━━━━━━━━━━━━━━━━\n\n` +
        `*🎨 Color Frequency:*\n` +
        `🔴 Red: ${freq.Red} (${pct(freq.Red)}%)\n` +
        `🟢 Green: ${freq.Green} (${pct(freq.Green)}%)\n` +
        `🟣 Violet: ${freq.Violet} (${pct(freq.Violet)}%)\n\n` +
        `*📏 Size Frequency:*\n` +
        `🔼 Big (5–9): ${bigCount} (${pct(bigCount)}%)\n` +
        `🔽 Small (0–4): ${smallCount} (${pct(smallCount)}%)\n\n` +
        `*🔢 Even/Odd:*\n` +
        `Even: ${evenCount}  |  Odd: ${oddCount}\n\n` +
        `*🔥 Current Streak:* ${streak.len}x ${colorEmoji(streak.color as WingoColor)} ${streak.color}\n\n` +
        `*🕐 Last 10 Results:*\n${last10colors}\n\n` +
        `*🧠 Next Prediction:*\n` +
        `🥇 ${colorEmoji(prediction.level1.color as WingoColor)} ${prediction.level1.color} #${prediction.level1.number}\n` +
        `🥈 ${colorEmoji(prediction.level2.color as WingoColor)} ${prediction.level2.color} #${prediction.level2.number}\n` +
        `🥉 ${colorEmoji(prediction.level3.color as WingoColor)} ${prediction.level3.color} #${prediction.level3.number}\n` +
        `Strategy: _${prediction.strategyUsed}_`,
      { parse_mode: "Markdown", ...mainMenuKeyboard() }
    );
  } catch (err) {
    logger.error({ err }, "Error generating analysis");
    ctx.reply("❌ Error generating analysis.");
  }
});

bot.command("predict", (ctx) => ctx.reply("Tap 🔮 Predict from the menu!", mainMenuKeyboard()));
bot.command("stats", (ctx) => ctx.reply("Tap 📊 Stats from the menu!", mainMenuKeyboard()));
bot.command("recent", (ctx) => ctx.reply("Tap 🕐 Recent from the menu!", mainMenuKeyboard()));
bot.command("result", async (ctx) => {
  const args = ctx.message.text.split(" ").slice(1);
  const numStr = args[0];
  if (!numStr || isNaN(parseInt(numStr))) {
    return ctx.reply("🎲 *What was the result?*\nTap a number:", { parse_mode: "Markdown", ...numberKeyboard() });
  }
  const num = parseInt(numStr);
  if (num < 0 || num > 9) return ctx.reply("❌ Number must be 0–9");
  await handleResultNumber(ctx.from.id, num, (msg, extra) => ctx.reply(msg, extra));
});

bot.on("text", (ctx) => {
  ctx.reply(
    "Use the menu buttons below 👇",
    mainMenuKeyboard()
  );
});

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

import { Telegraf, Markup } from "telegraf";
import { db } from "@workspace/db";
import { predictionsTable, wingoResultsCache } from "@workspace/db";
import { desc, eq, and, count, sql } from "drizzle-orm";
import { generatePrediction, buildRecentResults } from "./predictor.js";
import {
  getWingoResult,
  colorEmoji,
  sizeEmoji,
  checkColorWin,
  WingoColor,
} from "./wingo.js";
import { logger } from "../lib/logger.js";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  throw new Error("TELEGRAM_BOT_TOKEN is not set");
}

export const bot = new Telegraf(token);

async function getRecentCachedNumbers(limit = 20): Promise<number[]> {
  const rows = await db
    .select({ number: wingoResultsCache.number })
    .from(wingoResultsCache)
    .orderBy(desc(wingoResultsCache.fetchedAt))
    .limit(limit);
  return rows.map((r) => r.number).reverse();
}

async function saveResult(period: string, number: number) {
  const result = getWingoResult(number);
  await db
    .insert(wingoResultsCache)
    .values({
      period,
      number,
      color: result.color,
      size: result.size,
    })
    .onConflictDoNothing();
}

bot.start((ctx) => {
  const name = ctx.from.first_name ?? "there";
  ctx.reply(
    `👋 Welcome, *${name}*! I'm your *Wingo Color Predictor Bot* 🎯\n\n` +
      `I analyze recent Wingo results and give you *3-level predictions* to maximize your chances of winning.\n\n` +
      `*Commands:*\n` +
      `🔮 /predict — Get a new prediction\n` +
      `✅ /result <number> — Submit actual result (0–9)\n` +
      `📊 /stats — Your overall win statistics\n` +
      `🕐 /recent — Your last 10 predictions\n` +
      `❓ /help — Show all commands\n\n` +
      `_Start with_ /predict _to get your first prediction!_`,
    { parse_mode: "Markdown" }
  );
});

bot.help((ctx) => {
  ctx.reply(
    `*🤖 Wingo Predictor Bot — Commands*\n\n` +
      `🔮 /predict — Generate a 3-level color prediction\n` +
      `✅ /result <0–9> — Submit the actual Wingo result number\n` +
      `   Example: \`/result 7\`\n\n` +
      `📊 /stats — View your overall prediction win rates\n` +
      `🕐 /recent — View your last 10 predictions & results\n\n` +
      `*How 3-Level Prediction Works:*\n` +
      `• *Level 1* — Primary color prediction (highest confidence)\n` +
      `• *Level 2* — Secondary alternative color\n` +
      `• *Level 3* — Third color option (covers Violet)\n\n` +
      `If ANY level matches the result, that level wins! 🏆`,
    { parse_mode: "Markdown" }
  );
});

bot.command("predict", async (ctx) => {
  const userId = ctx.from.id;
  const username = ctx.from.username ?? ctx.from.first_name ?? "User";

  try {
    const recentNumbers = await getRecentCachedNumbers(20);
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

    const msg =
      `🎯 *3-Level Wingo Prediction* (ID: #${predId})\n` +
      `━━━━━━━━━━━━━━━━\n\n` +
      `🥇 *Level 1* — ${colorEmoji(prediction.level1.color as WingoColor)} *${prediction.level1.color}* | Number: *${prediction.level1.number}*\n` +
      `🥈 *Level 2* — ${colorEmoji(prediction.level2.color as WingoColor)} *${prediction.level2.color}* | Number: *${prediction.level2.number}*\n` +
      `🥉 *Level 3* — ${colorEmoji(prediction.level3.color as WingoColor)} *${prediction.level3.color}* | Number: *${prediction.level3.number}*\n\n` +
      `📈 *Confidence:* ${prediction.confidence}\n` +
      `📋 *History used:* ${recentResults.length} results\n\n` +
      `_After the round, submit the result with:_\n` +
      `/result <number>`;

    await ctx.reply(msg, { parse_mode: "Markdown" });
  } catch (err) {
    logger.error({ err }, "Error generating prediction");
    ctx.reply("❌ Error generating prediction. Please try again.");
  }
});

bot.command("result", async (ctx) => {
  const userId = ctx.from.id;
  const args = ctx.message.text.split(" ").slice(1);
  const numStr = args[0];

  if (!numStr || isNaN(parseInt(numStr))) {
    return ctx.reply(
      "❌ Please provide a number (0–9).\nExample: `/result 7`",
      { parse_mode: "Markdown" }
    );
  }

  const actualNum = parseInt(numStr);
  if (actualNum < 0 || actualNum > 9) {
    return ctx.reply("❌ Number must be between 0 and 9.");
  }

  const actualResult = getWingoResult(actualNum);
  const period = Date.now().toString();

  try {
    await saveResult(period, actualNum);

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
      return ctx.reply(
        `✅ Result saved: *${actualNum}* — ${colorEmoji(actualResult.color as WingoColor)} *${actualResult.color}* | ${sizeEmoji(actualResult.size as "Big" | "Small")}\n\n` +
          `No pending prediction found. Use /predict first!`,
        { parse_mode: "Markdown" }
      );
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
        period,
      })
      .where(eq(predictionsTable.id, pred.id));

    const winIcon = anyWon ? "🏆 WIN!" : "❌ LOSS";

    let resultMsg =
      `${winIcon}\n` +
      `━━━━━━━━━━━━━━━━\n\n` +
      `🎲 *Actual Result:* ${actualNum} — ${colorEmoji(actualResult.color as WingoColor)} *${actualResult.color}* | ${sizeEmoji(actualResult.size as "Big" | "Small")}\n\n` +
      `*Your Predictions:*\n` +
      `🥇 Level 1: ${colorEmoji(pred.pred1Color as WingoColor)} ${pred.pred1Color} #${pred.pred1Number} — ${wonLevel1 ? "✅ Color WIN" : "❌"}${wonLevel1Num ? " + 🎯 Number WIN!" : ""}\n` +
      `🥈 Level 2: ${colorEmoji(pred.pred2Color as WingoColor)} ${pred.pred2Color} #${pred.pred2Number} — ${wonLevel2 ? "✅ Color WIN" : "❌"}${wonLevel2Num ? " + 🎯 Number WIN!" : ""}\n` +
      `🥉 Level 3: ${colorEmoji(pred.pred3Color as WingoColor)} ${pred.pred3Color} #${pred.pred3Number} — ${wonLevel3 ? "✅ Color WIN" : "❌"}${wonLevel3Num ? " + 🎯 Number WIN!" : ""}\n\n`;

    if (anyWon) {
      const winningLevels = [];
      if (wonLevel1) winningLevels.push("Level 1");
      if (wonLevel2) winningLevels.push("Level 2");
      if (wonLevel3) winningLevels.push("Level 3");
      resultMsg += `🎉 *Won on:* ${winningLevels.join(", ")}\n\n`;
    }

    resultMsg += `_Use /predict for the next round or /stats for your stats._`;

    await ctx.reply(resultMsg, { parse_mode: "Markdown" });
  } catch (err) {
    logger.error({ err }, "Error processing result");
    ctx.reply("❌ Error saving result. Please try again.");
  }
});

bot.command("stats", async (ctx) => {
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
        "📊 No completed predictions yet.\nUse /predict then /result to track your stats!",
        { parse_mode: "Markdown" }
      );
    }

    const total = rows.length;
    const anyWins = rows.filter((r) => r.anyWon).length;
    const lvl1Wins = rows.filter((r) => r.wonLevel1).length;
    const lvl2Wins = rows.filter((r) => r.wonLevel2).length;
    const lvl3Wins = rows.filter((r) => r.wonLevel3).length;
    const pct = (n: number) => ((n / total) * 100).toFixed(1);

    const recent = rows.slice(-5);
    const recentStr = recent
      .map((r) => {
        const icon = r.anyWon ? "✅" : "❌";
        return `${icon} #${r.actualNumber} (${r.actualColor})`;
      })
      .join(" | ");

    await ctx.reply(
      `📊 *Your Prediction Stats*\n` +
        `━━━━━━━━━━━━━━━━\n\n` +
        `📋 *Total Predictions:* ${total}\n` +
        `🏆 *Overall Wins:* ${anyWins} (${pct(anyWins)}%)\n\n` +
        `*Per Level Win Rate:*\n` +
        `🥇 Level 1: ${lvl1Wins}/${total} (${pct(lvl1Wins)}%)\n` +
        `🥈 Level 2: ${lvl2Wins}/${total} (${pct(lvl2Wins)}%)\n` +
        `🥉 Level 3: ${lvl3Wins}/${total} (${pct(lvl3Wins)}%)\n\n` +
        `🕐 *Last 5 Results:*\n${recentStr}`,
      { parse_mode: "Markdown" }
    );
  } catch (err) {
    logger.error({ err }, "Error fetching stats");
    ctx.reply("❌ Error fetching stats. Please try again.");
  }
});

bot.command("recent", async (ctx) => {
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
        "🕐 No predictions yet. Use /predict to get started!",
        { parse_mode: "Markdown" }
      );
    }

    let msg = `🕐 *Your Last ${rows.length} Predictions*\n━━━━━━━━━━━━━━━━\n\n`;

    for (const r of rows) {
      const hasResult = r.actualNumber !== null;
      const status = !hasResult
        ? "⏳ Pending"
        : r.anyWon
          ? "✅ WIN"
          : "❌ LOSS";

      msg += `*#${r.id}* ${status}\n`;
      msg +=
        `  🥇 ${colorEmoji(r.pred1Color as WingoColor)}${r.pred1Color} #${r.pred1Number}  ` +
        `🥈 ${colorEmoji(r.pred2Color as WingoColor)}${r.pred2Color} #${r.pred2Number}  ` +
        `🥉 ${colorEmoji(r.pred3Color as WingoColor)}${r.pred3Color} #${r.pred3Number}\n`;

      if (hasResult) {
        msg += `  🎲 Result: *${r.actualNumber}* (${colorEmoji(r.actualColor as WingoColor)}${r.actualColor})\n`;
      }
      msg += "\n";
    }

    await ctx.reply(msg, { parse_mode: "Markdown" });
  } catch (err) {
    logger.error({ err }, "Error fetching recent predictions");
    ctx.reply("❌ Error fetching recent predictions. Please try again.");
  }
});

bot.on("text", (ctx) => {
  ctx.reply(
    "Use /predict to get a prediction, or /help to see all commands.",
    { parse_mode: "Markdown" }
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

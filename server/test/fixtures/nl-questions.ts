/**
 * A synthetic multilingual archive for natural-language question search.
 * Invented content only. Every answer sits in one turn of a longer session,
 * among sessions full of the everyday words questions are phrased with, so a
 * search that ranks by those words fails and one that ranks by rarity passes.
 */

export interface NlSession { key: string; title: string; turns: string[]; answerTurn: number }
export interface NlQuestion { language: string; question: string; session: string; quoted: string }

/** Everyday agent chatter in several languages: the words every question shares with every session. */
const CHATTER = [
  "How did we solve the problem? We checked the logs and the tests again, and then we fixed what was wrong in the code.",
  "Why did it fail? I think the build was fine, but the deploy did not work, so I tried it again with the same settings.",
  "Wie haben wir das Problem gelöst? Wir haben die Tests noch einmal laufen lassen, und dann hat es funktioniert, weil die Konfiguration stimmte.",
  "Warum hat das nicht funktioniert? Ich habe die Einstellungen geprüft und das Problem in der Datei gefunden, die wir gestern geändert haben.",
  "Comment avons-nous résolu le problème ? Nous avons vérifié les journaux et relancé les tests, puis tout a fonctionné.",
  "¿Cómo resolvimos el problema? Revisamos los registros y volvimos a ejecutar las pruebas, y luego todo funcionó.",
  "Как мы решили проблему? Мы проверили логи и снова запустили тесты, и потом всё заработало.",
  "どうやって問題を解決しましたか？ログを確認してテストをもう一度実行したら、うまくいきました。",
  "我们是怎么解决这个问题的？我们检查了日志，又运行了一次测试，然后就好了。",
  "كيف حللنا المشكلة؟ راجعنا السجلات وأعدنا تشغيل الاختبارات ثم نجح كل شيء.",
];

export const NL_SESSIONS: readonly NlSession[] = [
  { key: "login", title: "Desktop app work", answerTurn: 3, turns: ["The desktop sign-in spinner stays on \"Checking your Claude session\" forever. The fix: the keychain lock was held by a second helper process, so the desktop app now waits for the lock with a timeout and releases it on exit."] },
  { key: "uploads", title: "Sync tuning", answerTurn: 2, turns: ["Große wachsende Sitzungen werden jetzt höchstens einmal pro Stunde hochgeladen. Vorher schickte der Agent bei jeder Änderung die ganze Datei, das hat das WLAN verstopft. Die Drosselung gilt nur ab 50 MB."] },
  { key: "plinth", title: "Renovierung Flur", answerTurn: 1, turns: ["Für die Sockelleisten aus MDF empfehle ich einen lösemittelfreien Montagekleber auf Hybridbasis, zum Beispiel einen MS-Polymer-Kleber, weil er auf unebenem Putz haftet."] },
  { key: "vacation", title: "Arbeitsrecht Fragen", answerTurn: 2, turns: ["Bei einer Kündigung verfällt der Resturlaub nicht: nicht genommene Urlaubstage müssen abgegolten werden, also ausgezahlt, wenn sie bis zum Ende des Arbeitsverhältnisses nicht mehr genommen werden können."] },
  { key: "grok", title: "Batch generation status", answerTurn: 4, turns: ["All 300 Grok jobs failed with 402 Payment Required: the Grok Build usage balance is exhausted. It is not a rate limit that resets, the prepaid credit is spent."] },
  { key: "parquet", title: "Boden", answerTurn: 1, turns: ["Kratzer im Fertigparkett mit geöltem Finish lassen sich mit Pflegeöl und feiner Stahlwolle ausbessern. Tiefe Kratzer füllt man mit Hartwachs in passender Farbe."] },
  { key: "rls", title: "Search performance", answerTurn: 5, turns: ["Under FORCE ROW LEVEL SECURITY the planner never used the GIN index, because ts_match_vq is not leakproof. Marking ts_match_vq LEAKPROOF as superuser let the passage index serve the app role again, 0.3 s instead of 9 s."] },
  { key: "migration", title: "数据库", answerTurn: 2, turns: ["数据库迁移失败是因为新的索引名称和旧的冲突了，我们把索引改名后重新执行迁移就成功了。"] },
  { key: "ibuprofen", title: "صحة", answerTurn: 1, turns: ["الفرق بين الإيبوبروفين والباراسيتامول: الإيبوبروفين مضاد للالتهاب، أما الباراسيتامول فيخفف الألم والحمى فقط ولا يعالج الالتهاب."] },
  { key: "invoice", title: "Счета", answerTurn: 3, turns: ["Импорт счетов в бухгалтерии ломался из-за кодировки: файлы приходили в Windows-1251, а импорт ожидал UTF-8. Мы добавили определение кодировки."] },
];

export const NL_QUESTIONS: readonly NlQuestion[] = [
  { language: "de", question: "Wie haben wir das Problem gelöst, dass die Anmeldung in der Desktop-App bei \"Checking your Claude session\" hängt?", session: "login", quoted: "Checking your Claude session" },
  { language: "de", question: "Wie haben wir verhindert, dass große wachsende Sitzungen ständig neu hochgeladen werden?", session: "uploads", quoted: "einmal pro Stunde" },
  { language: "de", question: "Welchen Montagekleber sollte ich für die Sockelleisten nehmen?", session: "plinth", quoted: "Montagekleber" },
  { language: "de", question: "Was passiert mit meinem Resturlaub, wenn mir gekündigt wird?", session: "vacation", quoted: "Resturlaub" },
  { language: "en", question: "Why did all of the Grok jobs fail?", session: "grok", quoted: "402 Payment Required" },
  { language: "de", question: "Wie bekomme ich Kratzer aus dem Fertigparkett heraus?", session: "parquet", quoted: "Kratzer" },
  { language: "en", question: "Why did the planner ignore the GIN index under row level security, and what fixed it?", session: "rls", quoted: "leakproof" },
  { language: "zh", question: "数据库迁移为什么失败了？", session: "migration", quoted: "迁移失败" },
  { language: "ar", question: "ما الفرق بين الإيبوبروفين والباراسيتامول؟", session: "ibuprofen", quoted: "الإيبوبروفين" },
  { language: "ru", question: "Почему ломался импорт счетов в бухгалтерии?", session: "invoice", quoted: "Импорт счетов" },
];

/** The turns of one session: chatter around the answer, so every session holds the everyday words. */
export function turnsOf(session: NlSession, index: number): string[] {
  const turns: string[] = [];
  for (let ordinal = 0; ordinal < 8; ordinal += 1) {
    turns.push(ordinal === session.answerTurn ? session.turns[0]! : CHATTER[(index + ordinal) % CHATTER.length]!);
  }
  return turns;
}

/** Sessions of chatter only, which every question's everyday words match. */
export function distractors(count: number): { title: string; turns: string[] }[] {
  return Array.from({ length: count }, (_, index) => ({
    title: `Routine session ${index}`,
    turns: Array.from({ length: 6 }, (_, ordinal) => CHATTER[(index * 3 + ordinal) % CHATTER.length]!),
  }));
}

import { open } from "@revyl/verify";

const APP_ID = process.env.REVYL_WEB_APP_ID ?? "3b64be2e-8919-491b-8beb-6d69f9f74f5c";
const TARGET_URL = process.env.SURVEY_DESK_URL ?? "https://surveydesk.suchprotech.com";

async function main() {
  const session = await open({
    platform: "web",
    app: { appId: APP_ID, url: TARGET_URL },
  });

  try {
    await session.validation(
      "The Survey Desk landing page is visible with sample machines including old-mini.",
    );
    await session.instruction("Click the old-mini sample machine button.");
    await session.validation(
      "The verdict page for old-mini is visible showing counts for fit, miss, and could not tell.",
    );
    await session.instruction("Click the 'Suggest & build a stack' button and wait for the desk reply.");
    await session.validation(
      "An assistant reply is visible and the Stack & budget section lists at least one service with budget meters.",
    );
    await session.screenshot({ path: ".verify/verdict-stack.png" });
  } finally {
    await session.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

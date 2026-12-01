/// <reference types="chrome" />

import { expect, test, type FrameLocator } from "@playwright/test";
import {
  attach,
  openToolbarPopup,
  withWampExtension,
  type ExtensionFixture,
} from "./fixtures/wamp-inspector.js";

type Popup = Awaited<ReturnType<typeof openToolbarPopup>>;

async function sendCall(app: FrameLocator, procedure: string) {
  await app.getByRole("textbox", { name: "Procedure" }).fill(procedure);
  await app.getByRole("button", { name: "Send CALL" }).click();
  await expect(app.getByRole("status", { name: "CALL state" })).toContainText(
    "Received",
  );
}

async function launchInspector(
  popup: Popup,
  source: ExtensionFixture,
  button: string,
) {
  await expect
    .poll(() => popup.evaluate<boolean>(`Boolean(${button})`))
    .toBe(true);
  const panelUrl = `chrome-extension://${source.id}/src/devtools/panel.html`;
  const [panel] = await Promise.all([
    source.page.context().waitForEvent("page"),
    popup.evaluate(`setTimeout(() => (${button}).click(), 0)`),
  ]);
  await expect(panel).toHaveURL((url) => url.href.startsWith(panelUrl));
  return panel;
}

test("opens the exact WAMP connection from the toolbar and follows its source tab", async () => {
  test.setTimeout(60_000);
  await withWampExtension(async (source) => {
    const { page, app } = source;
    const longEndpointQuery = "very-long-connection-name-".repeat(12);
    await page.evaluate((query) => {
      const second = document.createElement("iframe");
      second.title = "Second WAMP app";
      second.src = "/app";
      document.body.append(second);
      for (let index = 0; index < 5; index += 1) {
        const frame = document.createElement("iframe");
        frame.title = "Extra WAMP app " + index;
        frame.hidden = true;
        frame.src = "/app?connection=" + query + index;
        document.body.append(frame);
      }
    }, longEndpointQuery);

    const secondApp = page.frameLocator('iframe[title="Second WAMP app"]');
    await expect(
      secondApp.getByRole("status", { name: "Connection status" }),
    ).toHaveText("Connected");
    await expect(
      page
        .frameLocator('iframe[title="Extra WAMP app 4"]')
        .locator("form button"),
    ).toBeEnabled();
    await sendCall(app, "demo.primary");
    await sendCall(secondApp, "demo.secondary");

    const popup = await openToolbarPopup(source);
    const buttons = "[...document.querySelectorAll('#connection-list button')]";
    await expect
      .poll(() => popup.evaluate<number>(`${buttons}.length`))
      .toBe(7);
    await expect
      .poll(() =>
        popup.evaluate(`(() => {
        const refresh = document.querySelector('#check-tab');
        const { width, height } = refresh.getBoundingClientRect();
        return { width, height, label: refresh.getAttribute('aria-label'), icon: refresh.querySelector('.icon')?.dataset.icon };
      })()`),
      )
      .toEqual({
        width: 28,
        height: 28,
        label: "Refresh current tab",
        icon: "refresh",
      });
    const layout = await popup.evaluate<{
      popupWidth: number;
      contentWidth: number;
      scrollable: boolean;
      endpointClipped: boolean;
      focused: boolean;
    }>(`(() => {
      const list = document.querySelector('#connection-list');
      const endpoint = [...list.querySelectorAll('.connection-endpoint')]
        .find(node => node.textContent.includes('?connection='));
      const button = endpoint.closest('button');
      button.focus();
      return {
        popupWidth: innerWidth,
        contentWidth: document.documentElement.scrollWidth,
        scrollable: list.scrollHeight > list.clientHeight,
        endpointClipped: endpoint.scrollWidth > endpoint.clientWidth,
        focused: document.activeElement === button
      };
    })()`);
    if (!layout) throw new Error("Could not measure the toolbar popup");
    expect(layout.popupWidth).toBeLessThanOrEqual(320);
    expect(layout.contentWidth).toBeLessThanOrEqual(layout.popupWidth);
    expect(layout.scrollable).toBe(true);
    expect(layout.endpointClipped).toBe(true);
    expect(layout.focused).toBe(true);

    const panel = await launchInspector(
      popup,
      source,
      `${buttons}.filter(button =>
        button.querySelector('.connection-endpoint').textContent.endsWith('/wire')
      ).at(-1)`,
    );
    const errors: string[] = [];
    panel.on("pageerror", (error) => errors.push(error.message));
    panel.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const messages = panel.getByRole("list", { name: "WAMP messages" });
    await expect(
      messages.getByText("demo.primary", { exact: true }),
    ).toBeVisible();
    await expect(
      messages.getByText("demo.secondary", { exact: true }),
    ).toHaveCount(0);
    const originalInspectorUrl = panel.url();

    await panel.setViewportSize({ width: 420, height: 650 });
    await expect(
      panel.getByRole("combobox", { name: "Connection" }),
    ).toBeVisible();
    await expect(
      messages.getByText("demo.primary", { exact: true }),
    ).toBeVisible();
    await panel.screenshot({
      path: test.info().outputPath("inspector-narrow.png"),
    });
    await panel.setViewportSize({ width: 1100, height: 720 });
    await expect(
      panel.getByRole("complementary", { name: "WebSocket connections" }),
    ).toBeVisible();
    await panel.screenshot({
      path: test.info().outputPath("inspector-wide.png"),
    });

    await sendCall(app, "demo.live");
    const liveCall = messages.getByText("demo.live", { exact: true });
    await expect(liveCall).toBeVisible();
    await liveCall.click();
    await panel.getByRole("button", { name: "Override response" }).click();
    await panel
      .locator("#response-override-body")
      .fill(JSON.stringify([["popup-override"]]));
    await panel.getByRole("button", { name: "Apply once" }).click();
    await expect(
      panel.getByText("Override pending", { exact: true }),
    ).toBeVisible();
    await sendCall(app, "demo.live");
    await expect(app.getByRole("log", { name: "Reply frame" })).toContainText(
      "popup-override",
    );

    await page.getByRole("button", { name: "Football" }).click();
    await expect(panel.locator("#inspected-url")).toContainText(
      "/sport/football",
    );
    await expect(
      messages.getByText("demo.primary", { exact: true }),
    ).toBeVisible();

    await page.locator('iframe[title="Second WAMP app"]').evaluate((frame) => {
      (frame as HTMLIFrameElement).src = "/app?connection=replaced";
    });
    await expect(
      panel.getByText("Closed connections", { exact: true }),
    ).toBeVisible();
    const closedPopup = await openToolbarPopup(source);
    const closedPanel = await launchInspector(
      closedPopup,
      source,
      `${buttons}.find(button => button.querySelector('.connection-meta').textContent.startsWith('Closed'))`,
    );
    await expect(
      closedPanel
        .getByRole("list", { name: "WAMP messages" })
        .getByText("demo.secondary", { exact: true }),
    ).toBeVisible();
    await closedPanel.close();

    await page.reload();
    await expect(
      app.getByRole("status", { name: "Connection status" }),
    ).toHaveText("Connected");
    await expect(
      messages.getByText("demo.primary", { exact: true }),
    ).toHaveCount(0);
    await sendCall(app, "demo.after-reload");
    await expect(
      messages.getByText("demo.after-reload", { exact: true }),
    ).toBeVisible();

    const stalePanel = await page.context().newPage();
    await stalePanel.goto(originalInspectorUrl);
    await stalePanel.setViewportSize({ width: 420, height: 650 });
    await expect(
      stalePanel.getByText("This connection is no longer available."),
    ).toBeVisible();
    const picker = stalePanel.getByRole("combobox", { name: "Connection" });
    await expect(picker).toHaveValue("");
    const replacementKey = await picker
      .locator("optgroup option")
      .getAttribute("value");
    await picker.selectOption(replacementKey!);
    await expect(
      stalePanel.getByText("demo.after-reload", { exact: true }),
    ).toBeVisible();
    await expect(
      stalePanel.getByText("This connection is no longer available."),
    ).toBeHidden();

    await page.close();
    await expect(
      panel.getByText("The source tab is no longer available."),
    ).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Clear messages" }),
    ).toBeDisabled();
    await expect(messages.getByRole("listitem")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test("opens the selected connection in the same Incognito window", async () => {
  await withWampExtension(async ({ fixture, id, page, root }) => {
    const context = page.context();
    const settings = await context.newPage();
    await settings.goto("chrome://extensions/?id=" + id);
    await settings.locator("#devMode").click();
    const incognitoAccess = settings
      .locator("#allow-incognito")
      .getByRole("switch");
    await incognitoAccess.click();
    await expect(incognitoAccess).toBeChecked();

    const panelUrl = "chrome-extension://" + id + "/src/devtools/panel.html";
    const controller = await context.newPage();
    await expect(async () => {
      await controller.goto(panelUrl);
      await expect(controller).toHaveURL(panelUrl);
    }).toPass({ timeout: 5_000 });
    const url = new URL("/?incognito", fixture.origin).href;
    await controller.evaluate(async (url) => {
      await chrome.windows.create({ url, incognito: true, focused: true });
    }, url);
    await expect.poll(() => fixture.replies.length).toBe(2);

    let targetId: string | undefined;
    await expect
      .poll(async () => {
        const { targetInfos } = await root.send("Target.getTargets", {
          filter: [{ type: "tab" }],
        });
        targetId = targetInfos.find((target) => target.url === url)?.targetId;
        return targetId;
      })
      .toBeDefined();
    const popup = await openToolbarPopup({ root, id, targetId: targetId! });
    await expect
      .poll(() =>
        popup.evaluate("document.querySelector('#tab-url')?.textContent"),
      )
      .toBe(url);
    await expect
      .poll(() =>
        popup.evaluate(`(() => {
          const state = document.querySelector('#capture-status')?.dataset.state;
          if (state === 'empty') document.querySelector('#check-tab').click();
          return state;
        })()`),
      )
      .toBe("connected");
    const source = await popup.evaluate<{ id: number; windowId: number }>(
      `chrome.tabs.query({ active: true, currentWindow: true })
        .then(([{ id, windowId }]) => ({ id, windowId }))`,
    );
    if (!source) throw new Error("Could not identify the Incognito source tab");
    await popup.evaluate(
      "setTimeout(() => document.querySelector('#connection-list button').click(), 0)",
    );

    const panelPrefix = panelUrl + "?tabId=" + source.id + "&";
    let panelTargetId: string | undefined;
    await expect
      .poll(async () => {
        const { targetInfos } = await root.send("Target.getTargets");
        panelTargetId = targetInfos.find((target) =>
          target.url.startsWith(panelPrefix),
        )?.targetId;
        if (panelTargetId) return "opened";
        return popup
          .evaluate("document.querySelector('#open-error').textContent")
          .catch(() => "");
      })
      .toBe("opened");

    const panel = await attach(root, panelTargetId!);
    await expect
      .poll(() =>
        panel.evaluate(
          `(async () => {
            const tab = await globalThis.chrome?.tabs?.getCurrent();
            return tab && { incognito: tab.incognito, windowId: tab.windowId };
          })()`,
        ),
      )
      .toEqual({ incognito: true, windowId: source.windowId });
    await expect
      .poll(() =>
        panel.evaluate("document.querySelector('#messages')?.textContent"),
      )
      .toContain("WELCOME");
  });
});

import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { withInspector } from "./fixtures/wamp-inspector.js";

test("keeps compact actions visible, named and reachable in right and short docks", async () => {
  test.setTimeout(60_000);
  await withInspector(async ({ app, inspect, frontend }) => {
    async function capture(filename: string) {
      const { data } = await frontend.command<{ data: string }>(
        "Page.captureScreenshot",
        { format: "png", fromSurface: true },
      );
      await writeFile(
        test.info().outputPath(filename),
        Buffer.from(data, "base64"),
      );
    }
    const click = (selector: string) =>
      inspect(
        `document.querySelector(${JSON.stringify(selector)}).click()`,
        true,
      );

    const dock = (side: "bottom" | "right") =>
      frontend.evaluate(`(async () => {
        const { DockController } = await import('./ui/legacy/legacy.js');
        DockController.DockController.instance().setDockSide(${JSON.stringify(side)});
      })()`);

    async function sizePanel(width: number, height: number) {
      await frontend.evaluate(`(() => {
        function findPanel(root) {
          const panel = root.querySelector('iframe[src$="/src/devtools/panel.html"]');
          if (panel) return panel;
          for (const element of root.querySelectorAll('*')) {
            if (!element.shadowRoot) continue;
            const result = findPanel(element.shadowRoot);
            if (result) return result;
          }
        }
        const panel = findPanel(document);
        for (const [name, value] of Object.entries({
          flex: '0 0 ${width}px',
          width: '${width}px',
          height: '${height}px',
          'min-width': '0',
          'max-width': '${width}px',
          'min-height': '0',
          'max-height': '${height}px',
          'align-self': 'start',
        })) panel.style.setProperty(name, value, 'important');
      })()`);
      await expect
        .poll(() => inspect("[innerWidth, innerHeight]"))
        .toEqual([width, height]);
    }

    async function insidePanel(selectors: string[]) {
      return inspect<boolean>(`(() => {
        return ${JSON.stringify(selectors)}.every(selector => {
          const element = document.querySelector(selector);
          if (!element?.checkVisibility()) return false;
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth && element.contains(hit);
        });
      })()`);
    }

    await app
      .getByRole("textbox", { name: "Procedure" })
      .fill("demo.compact.result");
    await app.getByRole("button", { name: "Send CALL" }).click();
    const callRow = `[...document.querySelectorAll('.message-row')].find(row => row.querySelector('.preview').textContent === 'demo.compact.result')`;
    await expect
      .poll(() => inspect(`(${callRow})?.querySelector('.latency')?.title`))
      .toBe("RESULT");
    await inspect(`(${callRow}).click()`, true);

    const formActions = [
      "#response-override-cancel",
      "#response-override-apply",
      "#response-override-enable",
    ];
    await dock("bottom");
    for (const width of [320, 420]) {
      await sizePanel(width, 272);
      await click("#response-override-open");
      await expect
        .poll(() => insidePanel([...formActions, "#response-override-body"]))
        .toBe(true);
      await click("#toggle-payload-search");
      await expect
        .poll(() => insidePanel([...formActions, "#payload-query"]))
        .toBe(true);
      await capture(`compact-${width}-editor.png`);
      await inspect(
        `document.querySelector('#response-override-body').value = 'not JSON'`,
      );
      await click("#response-override-apply");
      await expect
        .poll(() => insidePanel([...formActions, "#response-override-error"]))
        .toBe(true);
      await inspect(
        "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
      );
      await capture(`compact-${width}-validation.png`);
      await inspect(
        `document.querySelector('#payload-query').dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}))`,
      );
      await expect
        .poll(() => inspect("document.activeElement.id"))
        .toBe("toggle-payload-search");
      await click("#response-override-cancel");
      await expect
        .poll(() =>
          inspect("document.querySelector('#response-override-form').hidden"),
        )
        .toBe(true);
    }

    await dock("right");
    const iconActions = [
      "#toggle-payload-search",
      "#expand-inspector",
      "#close-inspector",
    ];
    for (const width of [320, 350, 360, 420]) {
      await sizePanel(width, 600);
      await expect
        .poll(() =>
          inspect(`(() => {
          const boxes = ${JSON.stringify(iconActions)}.map(selector => document.querySelector(selector).getBoundingClientRect());
          return boxes.every(box => box.width === 28 && box.height === 28 && box.top === boxes[0].top);
        })()`),
        )
        .toBe(true);
      await expect.poll(() => insidePanel(iconActions)).toBe(true);
    }
    await sizePanel(320, 600);

    await click("#show-search");
    await click("#filter-button");
    await click('#filter-types input[value="CALL"]');
    await click("#done-filters");
    await click("#hide-search");
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('#compact-filter-button')?.getAttribute('aria-label')",
        ),
      )
      .toBe("Filters, 1 active");
    await click("#compact-filter-button");
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('#message-filters').matches(':popover-open')",
        ),
      )
      .toBe(true);
    await click("#clear-filters");
    await click("#done-filters");

    await click("#compact-socket-details");
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('#socket-details').matches(':popover-open')",
        ),
      )
      .toBe(true);
    await click("#close-socket-details");
    await click("#columns-button");
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('#payload-columns').matches(':popover-open')",
        ),
      )
      .toBe(true);
    await click("#close-columns");
    await click("#response-override-open");
    await click("#response-override-apply");
    await expect
      .poll(() =>
        inspect(
          `(${callRow})?.querySelector('.override-badge:not([hidden]) .icon')?.dataset.icon`,
        ),
      )
      .toBe("hourglass");
    await capture("compact-override-pending.png");
    await app.getByRole("button", { name: "Send CALL" }).click();
    await expect
      .poll(() =>
        inspect(
          "Boolean(document.querySelector('.override-badge:not([hidden]) [data-icon=check-square]'))",
        ),
      )
      .toBe(true);
    await app
      .getByRole("textbox", { name: "Procedure" })
      .fill("demo.compact.pending");
    await app
      .getByRole("combobox", { name: "Server reply" })
      .selectOption("hold");
    await app.getByRole("button", { name: "Send CALL" }).click();
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('.latency.pending .latency-icon:not([hidden])')?.dataset.icon",
        ),
      )
      .toBe("clock");
    await capture("compact-320-dock.png");

    await click("#response-override-open");
    await click("#response-override-enable");
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('#compact-overrides-count')?.textContent",
        ),
      )
      .toBe("Overrides · 1/1 enabled");
    await click("#persistent-overrides-summary");
    await click(".persistent-override-more");
    await expect
      .poll(() => insidePanel([".persistent-override-delete-compact"]))
      .toBe(true);
    await click(".persistent-override-delete-compact");
    await expect
      .poll(() =>
        inspect("document.querySelector('#persistent-overrides').hidden"),
      )
      .toBe(true);
    await expect
      .poll(() => inspect("document.activeElement.id"))
      .toBe("show-search");

    await click("#preview-tab-actions");
    await expect
      .poll(() => insidePanel(["#close-all-compact-tabs"]))
      .toBe(true);
    await inspect("document.querySelector('#close-all-compact-tabs').focus()");
    await sizePanel(550, 600);
    await expect
      .poll(() => inspect("document.activeElement.id"))
      .toBe("close-all-preview-tabs");
    await sizePanel(320, 600);
    await click("#preview-tab-actions");
    await click("#close-all-compact-tabs");
    await expect
      .poll(() =>
        inspect("document.querySelector('#message-inspector').hidden"),
      )
      .toBe(true);
    await expect.poll(() => insidePanel(["#message-search"])).toBe(false);
    await inspect("document.querySelector('#show-search').focus()");
    const findKey = {
      key: "f",
      code: "KeyF",
      windowsVirtualKeyCode: 70,
      modifiers: 4,
    };
    await frontend.command("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      ...findKey,
    });
    await frontend.command("Input.dispatchKeyEvent", {
      type: "keyUp",
      ...findKey,
    });
    await expect
      .poll(() => inspect("document.activeElement.id"))
      .toBe("message-search");
    await expect.poll(() => insidePanel(["#message-search"])).toBe(true);
    await capture("compact-320-find.png");
  });
});

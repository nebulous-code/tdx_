// folder-picker.spec.ts — choosing a folder by typing part of its path, in the three places that do
// it: the full note editor, the note drawer, and "parent" in the folder form.
import { type Page, expect, test } from "@playwright/test";

async function setUp(page: Page) {
	const u = `${Date.now()}${Math.floor(Math.random() * 1e3)}`;
	const folder = async (name: string, parentId?: string) =>
		(
			await page.request.post("/api/folders", { data: { name, parentId } })
		).json();
	const mail = await folder(`Mail${u}`);
	const plan = await folder(`Plan${u}`);
	const mail26 = await folder("2026", mail.id);
	const plan10 = await folder("10", plan.id);
	const plan26 = await folder("2026", plan.id);
	const plan2 = await folder("2", plan.id);
	const title = `Pick ${u}`;
	const note = await (
		await page.request.post("/api/notes", {
			data: { title, folderId: mail26.id },
		})
	).json();
	const folderOf = async () =>
		(await (await page.request.get(`/api/notes/${note.id}`)).json()).folderId;
	return {
		u,
		title,
		note,
		mail,
		plan,
		mail26,
		plan26,
		plan2,
		plan10,
		folderOf,
	};
}
const box = (page: Page) => page.getByTestId("folder-picker");
const options = (page: Page) => page.getByTestId("folder-option");

test("full editor: search, pick with Enter, then save", async ({ page }) => {
	const s = await setUp(page);
	await page.goto("/#/notes");
	await page.locator(".notes").getByText(s.title).click();
	await expect(page.getByTestId("note-editor")).toBeVisible();
	await expect(page.locator(".folder-pick-now")).toContainText(
		`Mail${s.u}/2026`,
	);

	// nothing typed: the tree, by name with numbers in counting order, the current folder selected
	await box(page).focus();
	const all = await options(page).evaluateAll((els) =>
		els.map((e) => e.getAttribute("title")),
	);
	const at = all.indexOf(`Plan${s.u}`);
	expect(all.slice(at, at + 4)).toEqual(
		["", "/2", "/10", "/2026"].map((p) => `Plan${s.u}${p}`),
	);
	await expect(page.locator(".folder-pick-menu .on")).toHaveAttribute(
		"title",
		`Mail${s.u}/2026`,
	);
	await expect(page.locator(".folder-pick-menu .on")).toBeInViewport();

	// both 2026s, told apart by their parents
	await box(page).fill(`${s.u} 2026`);
	await expect(options(page)).toHaveCount(2);
	await box(page).fill(`2026 plan${s.u}`);
	await expect(options(page)).toHaveCount(1);
	await box(page).press("Enter");
	await expect(options(page)).toHaveCount(0);
	await expect(page.locator(".folder-pick-now")).toContainText(
		`Plan${s.u}/2026`,
	);
	expect(await s.folderOf()).toBe(s.mail26.id); // Enter picked, it didn't save

	await page.keyboard.press("Enter");
	await expect.poll(s.folderOf).toBe(s.plan26.id);
});

test("full editor: Esc, and Enter with no match, change nothing", async ({
	page,
}) => {
	const s = await setUp(page);
	await page.goto("/#/notes");
	await page.locator(".notes").getByText(s.title).click();
	await box(page).fill("no such folder anywhere");
	await expect(page.getByText("no folder matches")).toBeVisible();
	await box(page).press("Enter");
	await expect(page.getByText("no folder matches")).toBeVisible();
	await box(page).fill(`plan${s.u}`);
	await box(page).press("ArrowDown");
	await box(page).press("Escape");
	await expect(options(page)).toHaveCount(0);
	await expect(page.getByTestId("note-editor")).toBeVisible(); // Esc closed the list only
	await expect(page.locator(".folder-pick-now")).toContainText(
		`Mail${s.u}/2026`,
	);
});

test("drawer: arrows, Tab and the mouse pick too", async ({ page }) => {
	const s = await setUp(page);
	await page.goto("/#/tasks");
	await page.keyboard.press("/");
	await page.keyboard.type(s.title);
	await page.locator(".mixed-row", { hasText: s.title }).click();
	const drawer = page.locator(".detail", { has: box(page) });
	await box(page).fill(`plan${s.u}`);
	await expect(options(page)).toHaveCount(4);
	await box(page).press("ArrowDown");
	await box(page).press("ArrowDown");
	await box(page).press("Tab");
	await expect(drawer.locator(".folder-pick-now")).toContainText(
		`Plan${s.u}/10`,
	);
	await expect(drawer.locator("input[type=date]")).toBeFocused();

	await box(page).click();
	await box(page).fill(`plan${s.u} 2026`);
	await options(page).first().click();
	await expect(drawer.locator(".folder-pick-now")).toContainText(
		`Plan${s.u}/2026`,
	);
	await drawer.getByRole("button", { name: /save/ }).click();
	await expect.poll(s.folderOf).toBe(s.plan26.id);
});

test("folder form: the parent, without the folder itself or what is in it", async ({
	page,
}) => {
	const s = await setUp(page);
	await page.goto("/#/notes");
	await page
		.locator(".side, .sidebar")
		.first()
		.getByText(`Plan${s.u}`, { exact: true })
		.click({ button: "right" });
	await expect(page.getByText("edit folder")).toBeVisible();
	await expect(page.locator(".modal .folder-pick-now")).toContainText(
		"none (top level)",
	);
	await box(page).fill(`plan${s.u}`);
	await expect(page.getByText("no folder matches")).toBeVisible();
	await box(page).fill(`mail${s.u}`);
	await expect(options(page)).toHaveCount(2);
	await box(page).press("Enter");
	await expect(page.locator(".modal .folder-pick-now")).toContainText(
		`Mail${s.u}`,
	);
	await page.locator(".modal").getByRole("button", { name: /save/ }).click();
	const parent = async () =>
		(await (await page.request.get(`/api/folders/${s.plan.id}`)).json())
			.parentId;
	await expect.poll(parent).toBe(s.mail.id);

	// and back to the top level
	await page
		.locator(".side, .sidebar")
		.first()
		.getByText(`Plan${s.u}`, { exact: true })
		.click({ button: "right" });
	await box(page).fill("top level");
	await box(page).press("Enter");
	await page.locator(".modal").getByRole("button", { name: /save/ }).click();
	await expect.poll(async () => (await parent()) || null).toBe(null);
});

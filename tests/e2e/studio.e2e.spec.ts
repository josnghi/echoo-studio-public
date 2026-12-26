import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { startStudio } from '../../apps/control-plane/src/studio';
import { RecordingPresenceChannel } from '../helpers/runtime';

const canonicalPhoto = path.resolve('KOC', 'Tieu Hoa 1.png');
const secondCharacterPhoto = path.resolve('KOC', 'Tiểu Hoa 2.png');
const productPhoto = path.resolve('KOC', 'Tiểu Hoa 3.png');
const planTemplate = path.resolve('docs', 'ECHOO_PLAN_V1.template.json');
const providerProjectUrl = 'https://labs.google/fx/tools/flow/project/flow_project_e2e_existing';

async function imageNaturalWidth(image: Locator): Promise<number> {
  return image.evaluate(async (node: unknown) => {
    const media = node as { decode: () => Promise<void>; naturalWidth: number };
    await media.decode();
    return media.naturalWidth;
  });
}

const importedScript = JSON.stringify({
  schema_version: 'echoo-script-v1',
  content: {
    title: 'Video đi dạo của Tiểu Hoa',
    summary: 'Tiểu Hoa giới thiệu sản phẩm trong hai cảnh.',
    media_type: 'video',
    default_aspect_ratio: '9:16',
    target_duration_sec: 16,
  },
  scenes: [
    {
      order: 1,
      title: 'Bắt đầu',
      duration_sec: 8,
      visual_description: 'Tiểu Hoa bước vào khung hình và mỉm cười.',
      character_hints: ['Tiểu Hoa'],
      storyboard_prompt: 'Tiểu Hoa bước vào khung hình dọc, ánh sáng tự nhiên.',
    },
    {
      order: 2,
      title: 'Giới thiệu sản phẩm',
      duration_sec: 8,
      visual_description: 'Tiểu Hoa đưa sản phẩm về phía camera.',
      character_hints: ['Tiểu Hoa'],
      reference_requirements: [
        {
          type: 'product',
          label: 'Sản phẩm chính',
          description: 'Dùng ảnh sản phẩm đã tải vào thư viện.',
        },
      ],
    },
  ],
});

/** Real React UI + loopback HTTP + empty SQLite; external network stays blocked. */
test('M06-1B safe-mode journey uses realistic media and durable Studio rows', async ({
  page,
}, testInfo) => {
  for (const photo of [canonicalPhoto, secondCharacterPhoto, productPhoto])
    expect(statSync(photo).size).toBeGreaterThanOrEqual(2_000_000);

  const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-1b-e2e-'));
  const stateRoot = path.join(root, 'state');
  let studio: Awaited<ReturnType<typeof startStudio>> | undefined = await startStudio({
    stateRoot,
    webRoot: path.resolve('dist-web'),
    port: 0,
  });
  const openStudio = async () => {
    studio ??= await startStudio({ stateRoot, webRoot: path.resolve('dist-web'), port: 0 });
    await page.goto(`http://127.0.0.1:${studio.port}/`);
  };

  try {
    await page.route('**/*', async (route) => {
      const target = new URL(route.request().url());
      if (target.hostname !== '127.0.0.1') {
        await route.abort('blockedbyclient');
        throw new Error(`External network access was blocked: ${target.hostname}`);
      }
      await route.continue();
    });
    await openStudio();

    await test.step('1. create a project and open its project-scoped workspace', async () => {
      await expect(page.getByRole('heading', { name: 'Dự án của anh' })).toBeVisible();
      await page.getByRole('button', { name: 'Dự án mới' }).click();
      await page.getByLabel('Tên dự án').fill('Xưởng Tiểu Hoa');
      await page.getByLabel('Mô tả').fill('Không gian sản xuất nội dung hằng ngày');
      await page.getByLabel('Liên kết dự án nhà cung cấp (tuỳ chọn)').fill(providerProjectUrl);
      await page.getByRole('button', { name: 'Tạo dự án' }).click();
      await expect(page.getByRole('heading', { name: 'Xưởng Tiểu Hoa' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Kênh' })).toHaveCount(0);
    });

    await test.step('2. create a character with a realistic two-megabyte canonical image', async () => {
      await page.getByRole('button', { name: 'Nhân vật', exact: true }).click();
      await page.getByLabel('Tên nhân vật').fill('Tiểu Hoa');
      await page
        .getByLabel('Cốt lõi nhân vật')
        .fill('Tóc đen dài, khuôn mặt trái xoan, nụ cười tự nhiên');
      await page.getByLabel('Ảnh chuẩn').setInputFiles(canonicalPhoto);
      await page.getByRole('button', { name: 'Lưu nhân vật' }).click();
      await expect(page.getByText('Nhân vật chính')).toBeVisible();
      await expect(page.locator('.character-grid .character-card')).toHaveCount(1);
      expect(await imageNaturalWidth(page.locator('.character-grid img'))).toBeGreaterThan(100);
    });

    await test.step('3. create a second character while the first remains the main character', async () => {
      await page.getByLabel('Chọn hoặc tạo nhân vật').selectOption('__new__');
      await page.getByLabel('Tên nhân vật').fill('Minh An');
      await page.getByLabel('Cốt lõi nhân vật').fill('Tóc ngắn, phong thái điềm tĩnh');
      await page.getByLabel('Ảnh chuẩn').setInputFiles(secondCharacterPhoto);
      await page.getByRole('button', { name: 'Lưu nhân vật' }).click();
      await expect(page.locator('.character-grid .character-card')).toHaveCount(2);
      await expect(page.locator('.character-grid')).toContainText('Tiểu Hoa');
      await expect(page.locator('.character-grid')).toContainText('Minh An');
      await expect(page.getByText('Nhân vật chính')).toHaveCount(1);
    });

    await test.step('4. upload realistic media into the project library and render its thumbnail', async () => {
      await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
      await page.getByLabel('Chọn tệp hình ảnh hoặc video').setInputFiles(productPhoto);
      await page.getByLabel('Tên tư liệu').fill('Bộ sản phẩm');
      // M06-1c §7. The upload form now says what kind of thing this is, deliberately, instead of
      // inheriting whichever browse filter happened to be selected. There is no longer a free-text
      // box asking where the image came from: Echoo records that itself.
      await page.getByLabel('Loại tư liệu').selectOption('product');
      await expect(page.getByText(/Nguồn: anh đưa vào/u)).toBeVisible();
      await expect(page.getByLabel('Nguồn tạo ảnh')).toHaveCount(0);
      await page.getByRole('button', { name: 'Lưu vào dự án' }).click();
      await expect(page.locator('.library-asset').filter({ hasText: 'Bộ sản phẩm' })).toBeVisible();
      expect(
        await imageNaturalWidth(
          page.locator('.library-asset').filter({ hasText: 'Bộ sản phẩm' }).locator('img'),
        ),
      ).toBeGreaterThan(100);
    });

    await test.step('5. reuse that asset in a second project by choosing its thumbnail', async () => {
      await page.getByRole('button', { name: /Tất cả dự án/u }).click();
      await page.getByRole('button', { name: 'Dự án mới' }).click();
      await page.getByLabel('Tên dự án').fill('Xưởng Minh An');
      await page.getByLabel('Mô tả').fill('Dự án kiểm tra dùng lại media');
      await page.getByRole('button', { name: 'Tạo dự án' }).click();
      await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
      const reusable = page.locator('.asset-picker article').filter({ hasText: 'Bộ sản phẩm' });
      await expect(reusable.locator('img')).toBeVisible();
      await reusable.getByRole('button', { name: 'Liên kết asset' }).click();
      await expect(page.locator('.library-asset').filter({ hasText: 'Bộ sản phẩm' })).toBeVisible();
      await expect(page.getByText(/asset_[a-z0-9_]+/iu)).toHaveCount(0);
    });

    await test.step('6. import a versioned script and prove its scenes survive a runtime restart', async () => {
      await page.getByRole('button', { name: /Tất cả dự án/u }).click();
      await page
        .locator('.project-card')
        .filter({ hasText: 'Xưởng Tiểu Hoa' })
        .getByRole('button', { name: 'Mở dự án' })
        .click();
      await page.getByRole('button', { name: 'Nội dung mới' }).click();
      await page.getByLabel('Tên nội dung').fill('Giới thiệu sản phẩm');
      await page.getByRole('button', { name: 'Tạo nội dung' }).click();
      await page.getByRole('button', { name: 'Nhập JSON kịch bản' }).click();
      await page.getByLabel('Dán JSON').fill(importedScript);
      await page.getByRole('button', { name: 'Kiểm tra JSON' }).click();
      await expect(page.getByText('2 cảnh · 16 giây · video')).toBeVisible();
      await page.getByRole('button', { name: 'Nhập vào kịch bản' }).click();
      await expect(page.getByLabel('Mô tả hình ảnh').nth(0)).toHaveValue(
        'Tiểu Hoa bước vào khung hình và mỉm cười.',
      );

      await studio?.close();
      studio = undefined;
      await openStudio();
      await page
        .locator('.project-card')
        .filter({ hasText: 'Xưởng Tiểu Hoa' })
        .getByRole('button', { name: 'Mở dự án' })
        .click();
      await page.getByRole('button', { name: 'Mở nội dung' }).click();
      await expect(page.getByLabel('Mô tả hình ảnh').nth(1)).toHaveValue(
        'Tiểu Hoa đưa sản phẩm về phía camera.',
      );
    });

    await test.step('7. a stopped control plane reports failure and preserves typed form values', async () => {
      await page.getByRole('button', { name: /Tất cả dự án/u }).click();
      await page.getByRole('button', { name: 'Dự án mới' }).click();
      await page.getByLabel('Tên dự án').fill('Bản nháp không được mất');
      await page.getByLabel('Mô tả').fill('Nội dung vẫn ở đây sau lỗi');
      await studio?.close();
      studio = undefined;
      await page.getByRole('button', { name: 'Tạo dự án' }).click();
      await expect(page.getByRole('alert')).toContainText('Không thể hoàn tất thao tác');
      await expect(page.getByLabel('Tên dự án')).toHaveValue('Bản nháp không được mất');
      await expect(page.getByLabel('Mô tả')).toHaveValue('Nội dung vẫn ở đây sau lỗi');
      await expect(page.getByRole('button', { name: 'Tạo dự án' })).toBeEnabled();
    });

    await test.step('8. safe mode shows core money truth and refuses only because policy is off', async () => {
      await openStudio();
      await page
        .locator('.project-card')
        .filter({ hasText: 'Xưởng Tiểu Hoa' })
        .getByRole('button', { name: 'Mở dự án' })
        .click();
      await page.getByRole('button', { name: 'Mở nội dung' }).click();
      await page.getByRole('button', { name: 'Tạo' }).click();
      await page.locator('button.create-scene-row').nth(0).click();
      const model = page.getByRole('combobox', { name: 'Mô hình' });
      const review = page.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u });
      await expect(model).toHaveValue('Omni 1.2 Flash');
      await expect(
        page
          .getByText(
            'Omni 1.2 hiện chưa được phép dùng tư liệu trong Echoo. Tạm thời hãy chọn Veo 3.1 - Lite hoặc bỏ tư liệu đính kèm.',
            { exact: false },
          )
          .first(),
      ).toBeVisible();
      await expect(review).toBeDisabled();
      // The person explicitly chooses the offered workaround. References and policy gates stay in force.
      await model.selectOption('Veo 3.1 - Lite');
      await expect(model).toHaveValue('Veo 3.1 - Lite');
      await expect(
        page.getByText(
          'Độ phân giải "360p" không có trong lựa chọn của Veo 3.1 - Lite. Hãy chọn một giá trị trong danh sách.',
        ),
      ).toBeVisible();
      await page.getByText('Cài đặt mở rộng', { exact: true }).click();
      await page.getByRole('combobox', { name: 'Độ phân giải' }).selectOption('720p');
      await expect(review).toBeDisabled(); // Unsaved configuration still cannot be reviewed.
      await page.getByRole('button', { name: 'Lưu', exact: true }).click();
      await expect(model).toHaveValue('Veo 3.1 - Lite');
      await expect(page.getByText(/đang tắt theo chính sách runtime/iu)).toBeVisible();
      await expect(review).toBeEnabled();
      await review.click();
      await expect(page.getByText(/Chưa yêu cầu báo giá/iu)).toBeVisible();
      // The ceiling the field actually defaults to, exactly (M06-1c §4). A substring assertion on
      // "0 credit" would be satisfied by "100 credit" and prove nothing.
      await expect(page.getByText('100 credit', { exact: false })).toBeVisible();
      await page.getByRole('button', { name: 'Yêu cầu mã xác nhận' }).click();
      await expect(page.getByRole('alert')).toContainText(/đang tắt theo chính sách runtime/iu);
      await expect(page.locator('main')).not.toContainText(
        /\bM\d{2}(?:-\d)?\b|\bKI-\d+\b|\bD-\d+\b/u,
      );
    });

    await test.step('9. download the JSON template and get back a valid echoo-script-v1 document', async () => {
      // Step 8 deliberately left the policy refusal on screen. Dismiss it before driving anything
      // else: the error surface is modal by design and a click through it would be a false pass.
      await page.getByRole('alert').getByRole('button', { name: 'Đóng' }).click();
      await page.getByRole('button', { name: /Tất cả dự án/u }).click();
      await page
        .locator('.project-card')
        .filter({ hasText: 'Xưởng Tiểu Hoa' })
        .getByRole('button', { name: 'Mở dự án' })
        .click();
      await page.getByRole('button', { name: 'Mở nội dung' }).click();
      await page.getByRole('button', { name: 'Kịch bản', exact: true }).click();
      await page.getByRole('button', { name: 'Nhập JSON kịch bản' }).click();
      const download = await Promise.race([
        page.waitForEvent('download'),
        page
          .getByRole('button', { name: 'Tải template JSON' })
          .click()
          .then(() => null),
      ]);
      const saved = download ?? (await page.waitForEvent('download'));
      const file = await saved.path();
      const document = JSON.parse(readFileSync(file, 'utf8')) as {
        schema_version: string;
        scenes: unknown[];
      };
      expect(document.schema_version).toBe('echoo-script-v1');
      expect(document.scenes.length).toBeGreaterThan(0);
      await page.getByRole('button', { name: 'Đóng' }).click();
    });

    await test.step('10. import a three-day plan and see its size before anything is written', async () => {
      await page.getByRole('button', { name: /Tất cả dự án/u }).click();
      await page
        .locator('.project-card')
        .filter({ hasText: 'Xưởng Tiểu Hoa' })
        .getByRole('button', { name: 'Mở dự án' })
        .click();
      await page.getByRole('button', { name: 'Nhập kế hoạch JSON' }).click();
      await page.getByLabel('Dán JSON').fill(readFileSync(planTemplate, 'utf8'));
      await page.getByRole('button', { name: 'Kiểm tra JSON' }).click();
      await expect(page.getByText(/3 ngày · 3 nội dung · 4 cảnh/u)).toBeVisible();
      // The preview writes nothing: the list behind the dialog is unchanged until the confirm.
      await page.getByRole('button', { name: 'Tạo nội dung theo kế hoạch' }).click();
      await expect(page.locator('.script-import-dialog')).toHaveCount(0);
      await expect(page.locator('.content-list')).toContainText('KOC debut');
      await expect(page.locator('.content-list')).toContainText('Bắt trend nhảy');
      await expect(page.locator('.content-list')).toContainText('Một buổi sáng ở Vũng Tàu');
    });

    await test.step('11. refuse a plan whose days collide, in Vietnamese, naming the day', async () => {
      const plan = JSON.parse(readFileSync(planTemplate, 'utf8')) as {
        days: Array<{ day: number }>;
      };
      plan.days[1]!.day = 1;
      await page.getByRole('button', { name: 'Nhập kế hoạch JSON' }).click();
      await page.getByLabel('Dán JSON').fill(JSON.stringify(plan));
      await page.getByRole('button', { name: 'Kiểm tra JSON' }).click();
      await expect(page.getByRole('alert')).toContainText('Ngày 1 bị trùng trong kế hoạch.');
      await page.getByRole('button', { name: 'Đóng', exact: true }).first().click();
    });

    await test.step('12. the existing reference picker serves character, library and shot role slots', async () => {
      // M06-1e §3.2. One component, three placements. Before this it existed on one, so the library
      // surface said "Không đính kèm tư liệu nào." on every confirmation and the video surface had
      // nothing to attach — which is why selecting an image hung.
      await page.getByRole('button', { name: 'Nhân vật' }).click();
      await expect(page.locator('.reference-picker')).toHaveCount(1);
      // The canonical image is attached by default and says which one it is.
      await expect(page.locator('.reference-anchor')).toContainText('Ảnh mỏ neo');
      // The library asset uploaded in step 4 is offered, by thumbnail rather than by identifier.
      await expect(
        page.locator('.reference-choices').getByRole('checkbox', { name: 'Bộ sản phẩm' }),
      ).toBeVisible();

      await page.getByRole('button', { name: 'Thư viện', exact: true }).click();
      await expect(page.locator('.reference-picker')).toHaveCount(1);

      await page.getByRole('button', { name: 'Nội dung' }).click();
      await page.getByRole('button', { name: 'Mở nội dung' }).first().click();
      await page.getByRole('button', { name: 'Tạo', exact: true }).click();
      await page.locator('button.create-scene-row').first().click();
      await expect(page.locator('.reference-slots')).toHaveCount(1);
      await expect(page.getByRole('group', { name: 'Nhân vật', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Thêm tư liệu: Bối cảnh', exact: true }).click();
      await expect(page.locator('.reference-picker')).toHaveCount(1);
      await expect(
        page.locator('.reference-choices').getByRole('checkbox', { name: 'Bộ sản phẩm' }),
      ).toBeVisible();

      // No surface renders an identifier for any of it (M06-1b §4).
      expect(await page.locator('.reference-picker').innerText()).not.toMatch(
        /\b(?:asset|koc_reference)_[0-9a-f]{8}/u,
      );
    });

    // Step 12 left the page inside one content item on the Tạo tab, which is where the responsive
    // check below belongs.
    await page.screenshot({ path: testInfo.outputPath('m06-1b-studio.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('button', { name: 'Tạo', exact: true })).toBeVisible();
    expect(
      await page.evaluate<boolean>(
        'document.documentElement.scrollWidth <= document.documentElement.clientWidth',
      ),
    ).toBe(true);
  } finally {
    await studio?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * M06-1c §6, driven through the real UI, the real loopback transport and a real SQLite file.
 *
 * The code here is minted by the test's own channel inside the test process. It is a machine value
 * this test generated; the Product Owner's own code is never read, asked for, or inferred by
 * anything in this repository.
 */
test('presence unlocks once, locks again, and the switch survives a restart', async ({ page }) => {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-1c-presence-e2e-'));
  const stateRoot = path.join(root, 'state');
  const channel = new RecordingPresenceChannel();
  let studio: Awaited<ReturnType<typeof startStudio>> | undefined = await startStudio({
    stateRoot,
    webRoot: path.resolve('dist-web'),
    port: 0,
    presenceChannel: channel,
  });
  const openStudio = async () => {
    studio ??= await startStudio({
      stateRoot,
      webRoot: path.resolve('dist-web'),
      port: 0,
      presenceChannel: channel,
    });
    await page.goto(`http://127.0.0.1:${studio.port}/`);
  };
  const unlock = async () => {
    const before = channel.notices.length;
    await page.getByRole('button', { name: 'Mở khoá' }).click();
    await expect.poll(() => channel.notices.length).toBeGreaterThan(before);
    await page
      .getByLabel('Mã hiện diện từ terminal runtime')
      .fill(channel.notices.at(-1)?.code ?? '');
    await page.getByRole('button', { name: 'Xác nhận mở khoá' }).click();
    await expect(page.getByText('Đã mở khoá')).toBeVisible();
  };

  try {
    await openStudio();

    await test.step('a fresh database is switched on and locked', async () => {
      await expect(page.getByText('Đang khoá')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Mở khoá' })).toBeVisible();
    });

    await test.step('turning the switch off while locked is refused, saying a session is needed', async () => {
      await page.getByRole('button', { name: 'Hệ thống', exact: true }).click();
      await page.getByRole('radio', { name: 'Tắt' }).check();
      await expect(page.getByText(/Hãy mở khoá bằng mã hiện diện trước/u)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Lưu cài đặt hiện diện' })).toBeDisabled();
    });

    await test.step('one code unlocks a session, and the header shows the time remaining', async () => {
      await unlock();
      await expect(page.getByText(/còn \d+g \d+p/u)).toBeVisible();
      expect(channel.notices, 'unlocking must mint exactly one code').toHaveLength(1);
    });

    await test.step('Khoa lai ends the session immediately, from anywhere', async () => {
      await page.getByRole('button', { name: 'Khoá lại' }).click();
      await expect(page.getByText('Đang khoá')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Mở khoá' })).toBeVisible();
    });

    await test.step('the switch goes off once unlocked, and survives a control-plane restart', async () => {
      await unlock();
      await page.getByRole('radio', { name: 'Tắt' }).check();
      await page.getByRole('button', { name: 'Lưu cài đặt hiện diện' }).click();
      await expect(page.getByText('Đang tắt xác nhận hiện diện')).toBeVisible();

      await studio?.close();
      studio = undefined;
      await openStudio();
      // The switch is durable and stays off; the session was bound to the process that died and is
      // gone with it, so there is no unlock control to be found either.
      await expect(page.getByText('Đang tắt xác nhận hiện diện')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Khoá lại' })).toHaveCount(0);
    });
  } finally {
    await studio?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * M06-1i §9, at the Studio desktop acceptance viewport of 1440x900 CSS pixels.
 *
 * The real built Studio against a real control plane; only the results read and the media are
 * answered by the test, because four settled candidates of one live batch cannot be manufactured
 * honestly offline. The media is 1080x1920, a real 9:16 frame far larger than a card, so a layout
 * that let an image size its own card would fail here.
 */
test('four 9:16 candidates of one batch sit together at 1440x900 without horizontal scrolling', async ({
  page,
}) => {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-m06-1i-cards-e2e-'));
  const studio = await startStudio({
    stateRoot: path.join(root, 'state'),
    webRoot: path.resolve('dist-web'),
    port: 0,
  });
  const tall =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">' +
    '<rect width="1080" height="1920" fill="#c96"/></svg>';
  const results = (requestId: string, projectId: string) => ({
    contractVersion: 1,
    requestId,
    ok: true,
    data: [
      {
        sceneOrder: 1,
        sceneLabel: 'Tiểu Hoa bước vào khung hình',
        requestedOutputCount: 4,
        usableOutputCount: 4,
        generations: [
          {
            contractVersion: 1,
            projectId,
            jobId: 'job_cards_e2e',
            providerId: 'google_flow',
            providerDisplayName: 'Google Flow',
            createdAt: '2026-09-16T00:00:00.000Z',
            targetKind: 'storyboard',
            state: 'succeeded',
            terminal: true,
            failure: null,
            requestedOutputCount: 4,
            usableOutputCount: 4,
            candidates: [1, 2, 3, 4].map((ordinal) => ({
              ordinal,
              disposition: 'completed',
              progress: null,
              providerMessage: null,
              providerMessageSource: null,
              assetId: `asset_card_${String(ordinal)}`,
              mimeType: 'image/png',
              usable: true,
            })),
            updatedAt: '2026-09-16T00:00:00.000Z',
          },
        ],
      },
    ],
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route('**/*', async (route) => {
      const target = new URL(route.request().url());
      if (target.hostname !== '127.0.0.1') return route.abort('blockedbyclient');
      if (target.pathname.startsWith('/__echoo/ui/assets/'))
        return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: tall });
      if (target.pathname === '/__echoo/api/v1/studioContentResults') {
        const request = route.request().postDataJSON() as {
          requestId: string;
          input: { contentId: string };
        };
        // The generation belongs to the content's own project, read from the Studio's own API, so
        // the frame rule offers the selection action the card must show.
        const content = (await (
          await route.fetch({
            url: new URL('/__echoo/api/v1/studioContentsGet', target).toString(),
            postData: JSON.stringify({
              contractVersion: 1,
              requestId: 'req_cards_content',
              input: { contentId: request.input.contentId },
            }),
          })
        ).json()) as { data: { projectId: string } };
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(results(request.requestId, content.data.projectId)),
        });
      }
      return route.continue();
    });
    await page.goto(`http://127.0.0.1:${String(studio.port)}/`);

    await page.getByRole('button', { name: 'Dự án mới' }).click();
    await page.getByLabel('Tên dự án').fill('Xưởng so sánh');
    await page.getByRole('button', { name: 'Tạo dự án' }).click();
    await page.getByRole('button', { name: 'Nội dung mới' }).click();
    await page.getByLabel('Tên nội dung').fill('Bốn phương án');
    await page.getByRole('button', { name: 'Tạo nội dung' }).click();
    // A scene record, so each card offers its selection action rather than the reason it cannot.
    await page.getByRole('button', { name: 'Nhập JSON kịch bản' }).click();
    await page.getByLabel('Dán JSON').fill(
      JSON.stringify({
        schema_version: 'echoo-script-v1',
        content: {
          title: 'Bốn phương án',
          media_type: 'video',
          default_aspect_ratio: '9:16',
          target_duration_sec: 8,
        },
        scenes: [
          {
            order: 1,
            title: 'Bắt đầu',
            duration_sec: 8,
            visual_description: 'Tiểu Hoa bước vào khung hình',
          },
        ],
      }),
    );
    await page.getByRole('button', { name: 'Kiểm tra JSON' }).click();
    await page.getByRole('button', { name: 'Nhập vào kịch bản' }).click();
    await expect(page.getByLabel('Mô tả hình ảnh').nth(0)).toHaveValue(
      'Tiểu Hoa bước vào khung hình',
    );
    await page.getByRole('button', { name: 'Kết quả', exact: true }).click();

    const cards = page.locator('.result-run .candidate');
    await expect(cards).toHaveCount(4);
    const images = page.locator('.result-run img.candidate-media');
    for (const image of await images.all()) {
      await expect.poll(() => imageNaturalWidth(image)).toBe(1080);
    }
    // The row's bottom brought to the viewport's bottom: what fits above it is what a person sees at once.
    await cards.first().evaluate((card) =>
      (card as unknown as { scrollIntoView(options: { block: string }): void }).scrollIntoView({
        block: 'end',
      }),
    );

    const boxes = await Promise.all(
      (await cards.all()).map(async (card) => {
        const box = await card.boundingBox();
        if (!box) throw new Error('a candidate card has no layout box');
        return box;
      }),
    );
    // One row, inside the viewport horizontally and vertically, all at once.
    expect(new Set(boxes.map((box) => Math.round(box.y))).size, 'one row').toBe(1);
    for (const box of boxes) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1440);
      expect(box.y).toBeGreaterThanOrEqual(0);
      // Rounded: scrolling moves by whole pixels and the layout ends on a fraction of one.
      expect(Math.round(box.y + box.height), JSON.stringify(boxes)).toBeLessThanOrEqual(900);
    }
    // The image never sizes its card: a 1920-pixel-tall frame renders well under the viewport.
    for (const image of await images.all()) {
      const box = await image.boundingBox();
      expect(box?.height ?? Number.POSITIVE_INFINITY).toBeLessThan(400);
    }
    // Each card's status and its selection action are in view.
    for (const card of await cards.all()) {
      await expect(card.getByText('Đã có media')).toBeInViewport();
      await expect(card.getByRole('button', { name: 'Dùng cho cảnh này' })).toBeInViewport();
    }
    const scroll = await page.evaluate(() => {
      const element = (
        globalThis as unknown as {
          document: { documentElement: { scrollWidth: number; clientWidth: number } };
        }
      ).document.documentElement;
      return { scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
    });
    expect(scroll.scrollWidth, 'no horizontal page scroll').toBeLessThanOrEqual(scroll.clientWidth);

    // Selecting may open a larger view; it is contained too.
    await cards.first().getByRole('button', { name: 'Xem lớn' }).click();
    const preview = page.getByRole('dialog', { name: 'Phương án 1' });
    await expect(preview).toBeVisible();
    const previewBox = await preview.locator('img').boundingBox();
    expect(previewBox?.height ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(900);
    await preview.getByRole('button', { name: 'Đóng' }).click();
    await expect(preview).toHaveCount(0);
  } finally {
    await studio.close();
    rmSync(root, { recursive: true, force: true });
  }
});

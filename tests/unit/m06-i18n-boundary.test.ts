import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('M06 application-copy i18n boundary', () => {
  it('keeps named application-owned Studio copy out of product components', () => {
    const componentSources = ['App.tsx', 'M06Studio.tsx', 'StudioPrimitives.tsx', 'StudioViews.tsx']
      .map((name) => readFileSync(path.resolve('apps/studio-web/src', name), 'utf8'))
      .join('\n');
    const applicationCopy = [
      'Dự án của anh',
      'Kịch bản',
      'Nhân vật',
      'Thư viện',
      'Hệ thống',
      'Đang chờ tới lượt',
      'Chưa rõ kết quả',
      'Kiểm tra lại',
      'Sao chép mã lỗi',
      'Projects',
      'Characters',
      'Library',
      'Waiting for its turn',
      'Outcome unknown',
      'Copy error report',
      'Chưa bật nhà cung cấp trực tiếp',
      'Nội dung mới',
      'Tạo dự án',
      'Live provider is not enabled',
    ];
    for (const copy of applicationCopy) {
      const escaped = copy.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      const hardcodedLiteral = new RegExp(`(?:["'\\x60]${escaped}["'\\x60]|>${escaped}<)`, 'u');
      expect(componentSources, `${copy} must come from the message catalogue`).not.toMatch(
        hardcodedLiteral,
      );
    }

    // Provider/model names and deliberate technical vocabulary are outside this rule. In this
    // implementation provider metadata is supplied by the capability catalogue at runtime.
  });
});

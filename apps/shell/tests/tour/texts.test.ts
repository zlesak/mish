import { describe, expect, it } from 'vitest';
import { createI18n } from '@mish/i18n';
import { stepTexts } from '../../src/tour/texts';

describe('#1058 the texts of the tour where there is no mouse', () => {
  it('speaks of touch, not of the mouse and the keys', async () => {
    const i18n = await createI18n({ language: 'cs', namespaces: ['tour'] });
    const t = i18n.getFixedT(null, 'tour');
    const touch = stepTexts(t, true);
    const mouse = stepTexts(t, false);
    expect(mouse.model3d.body).toContain('myši');
    expect(touch.model3d.body).toContain('prst');
    expect(touch.model3d.body).not.toMatch(/myš|šipk|klik/i);
    expect(touch.welcome.body).not.toContain('Esc');
    expect(touch.reading).toEqual(mouse.reading);
  });
});

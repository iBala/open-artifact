import { describe, expect, it } from 'vitest';
import { buildMermaidConfig, mermaidPalette } from '../../src/doc/mermaid-render';

describe('mermaid theme rendering', () => {
  it('uses strict security and base theme with custom variables across light and dark modes', () => {
    const light = buildMermaidConfig('light', 'linear');
    const dark = buildMermaidConfig('dark', 'linear');

    expect(light.securityLevel).toBe('strict');
    expect(light.theme).toBe('base');
    expect(light.flowchart.curve).toBe('basis');
    expect(light.themeVariables.darkMode).toBe(false);
    expect(light.themeVariables.primaryColor).toBe('#ffffff');
    expect(light.themeVariables.secondaryBorderColor).toBe('#5e6ad2');

    expect(dark.themeVariables.darkMode).toBe(true);
    expect(dark.themeVariables.primaryColor).toBe('#191c24');
    expect(dark.themeVariables.secondaryBorderColor).toBe('#7380ec');
  });

  it('adapts accent colors to every supported app style', () => {
    expect(mermaidPalette('light', 'linear').accent).toBe('#5e6ad2');
    expect(mermaidPalette('light', 'mono').accent).toBe('#111318');
    expect(mermaidPalette('light', 'cupertino').accent).toBe('#0071e3');
    expect(mermaidPalette('light', 'classic').accent).toBe('#3141f5');
  });
});

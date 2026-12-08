import { describe, expect, it } from 'vitest';
import { renderTemplate, templateVariables } from './template.js';

describe('prompt templates', () => {
  it('lists unique variables', () => {
    expect(templateVariables('Hello {{name}}, today is {{ day }}. {{name}}')).toEqual(['name', 'day']);
  });

  it('renders values', () => {
    expect(renderTemplate('Report for {{company}}.', { company: 'Northwind' })).toBe('Report for Northwind.');
  });

  it('rejects missing variables', () => {
    expect(() => renderTemplate('Hello {{name}}', {})).toThrow(/Missing prompt variables: name/);
  });
});

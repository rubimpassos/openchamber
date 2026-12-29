import { act } from 'react';
import { dict } from '@/lib/i18n/messages/en';

/** Opens what the page keeps behind "Advanced". */
export const openAdvanced = async (container: ParentNode): Promise<void> => {
  const trigger = container.querySelector<HTMLButtonElement>('[data-settings-item="mcp.advanced"] button');
  if (!trigger) throw new Error('Missing Advanced');
  if (trigger.getAttribute('aria-expanded') !== 'true') await act(async () => { trigger.click(); });
};

/** Opens a server's actions menu and answers its entries. */
export const openServerActions = async (container: ParentNode, name: string): Promise<HTMLElement[]> => {
  const label = dict['settings.mcp.grid.actionsAria'].replace('{name}', name);
  const trigger = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.getAttribute('aria-label') === label);
  if (!trigger) throw new Error(`Missing actions for ${name}`);
  await act(async () => { trigger.click(); });
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
};

export const chooseServerAction = async (container: ParentNode, name: string, label: string): Promise<void> => {
  const action = (await openServerActions(container, name)).find((item) => item.textContent === label);
  if (!action) throw new Error(`Missing action ${label}`);
  await act(async () => { action.click(); });
};

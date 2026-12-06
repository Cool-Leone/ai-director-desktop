export const timelineValue = page => page.getByRole('combobox', { name: '切换章节时间线', exact: true }).getAttribute('data-value');

export async function selectTimeline(page, id) {
  const trigger = page.getByRole('combobox', { name: '切换章节时间线', exact: true });
  await trigger.click();
  await page.getByRole('listbox', { name: '章节时间线列表' }).locator(`[role="option"][data-value="${id}"]`).click();
}

export async function timelineLabels(page, group) {
  const trigger = page.getByRole('combobox', { name: '切换章节时间线', exact: true });
  await trigger.click();
  const list = page.getByRole('listbox', { name: '章节时间线列表' });
  const scope = group ? list.getByRole('group', { name: group, exact: true }) : list;
  const labels = await scope.getByRole('option').allTextContents();
  await trigger.press('Escape');
  return labels.map(label => label.replace(/✓$/, '').trim());
}

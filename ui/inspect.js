'use strict';
const show = async () => {
  const item = await window.inspecting.item();
  document.getElementById('name').textContent = item ? item.name : '';
  document.getElementById('name').title = item ? item.name : '';
};
for (const choice of ['delete', 'keep']) document.getElementById(choice).addEventListener('click', () => window.inspecting.decide(choice));
window.inspecting.onChange(show);
show();

// Reads every open petition and builds the body it would send. Sends nothing.
// node test/dry-run.mjs
import { listPetitions, readForm, buildBody, sleep } from '../lib.js';

const profile = {
  firstName: 'Test', lastName: 'Test', email: 'test@example.com',
  postalCode: '75001', city: 'Paris', country: 'FR', phoneNumber: '', newsletter: false,
};

const list = await listPetitions();
console.log(`${list.length} petitions listed\n`);
let ready = 0;
for (const p of list) {
  const form = await readForm(p.url).catch((e) => ({ error: e.message }));
  let line;
  if (!form) line = 'NO FORM';
  else if (form.error) line = `ERROR ${form.error}`;
  else {
    const { body, missing } = buildBody(form, profile);
    if (missing.length) line = `#${form.id} MISSING ${missing.join(',')}`;
    else { ready++; line = `#${form.id} ok  ${[...body.keys()].join(',')}`; }
  }
  console.log(`${line.padEnd(70)} ${p.title.slice(0, 60)}`);
  await sleep(300);
}
console.log(`\n${ready}/${list.length} ready to sign`);

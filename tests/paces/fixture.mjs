/** Tiny subprocess fixture: the local and shared harnesses use the same control. */
import { beginCheck } from '../../tools/paces-control.mjs';
import { check, group, report } from '../../tools/paces-fixtures.mjs';

const finish = beginCheck('local / first [literal]');
if (finish !== null) {
  try {
    console.log('ran local body');
  } finally {
    finish();
  }
}

group('shared');
await check('second', () => {
  console.log('ran shared body');
});
await check('failure', () => {
  throw new Error('intentional fixture failure');
});
report();

// Typed fixtures of the subgraph mock, loaded by Vite JSON import (browser-only module, like logic/abi.js).
// The files live in packages/subgraph/mock/fixtures and are never copied here; the tests read them with fs.
import localSim from '../../../../packages/subgraph/mock/fixtures/local-sim.json';
import s3 from '../../../../packages/subgraph/mock/fixtures/s3.json';
import s4 from '../../../../packages/subgraph/mock/fixtures/s4.json';
import s5 from '../../../../packages/subgraph/mock/fixtures/s5.json';
import e1 from '../../../../packages/subgraph/mock/fixtures/e1.json';
import e2 from '../../../../packages/subgraph/mock/fixtures/e2.json';
import e2b from '../../../../packages/subgraph/mock/fixtures/e2b.json';
import e3 from '../../../../packages/subgraph/mock/fixtures/e3.json';
import e4 from '../../../../packages/subgraph/mock/fixtures/e4.json';
import e5 from '../../../../packages/subgraph/mock/fixtures/e5.json';
import e6 from '../../../../packages/subgraph/mock/fixtures/e6.json';
// Plan P1 'Pool project' (five escrows, logic/scenarios.js PLAN_P1).
import p1 from '../../../../packages/subgraph/mock/fixtures/p1.json';

export const FIXTURES = Object.freeze({
  'local-sim.json': localSim,
  's3.json': s3,
  's4.json': s4,
  's5.json': s5,
  'e1.json': e1,
  'e2.json': e2,
  'e2b.json': e2b,
  'e3.json': e3,
  'e4.json': e4,
  'e5.json': e5,
  'e6.json': e6,
  'p1.json': p1,
});

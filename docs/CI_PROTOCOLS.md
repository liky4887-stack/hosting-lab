# Hosting Lab checks

Hosting Lab has two different server interfaces. The real-only gateway replaced the simulated provider APIs; the six original suites still exercise the simulator. Running these against the real-only entry point fails on the first missing routes or login and then reports missing simulator state files. Do not add retired routes back to the deployment or substitute live provider data.

`local-prototype` is one required job. It exercises the candidate production gateway using an isolated current-runtime contract test and runs the current UI tests. It then runs all six original suites, unchanged, using the last historically green simulator source (`a9c740dc58a87de97e674e25cee0f1f5aa2e4432`) as a test fixture with its own lockfile. The current checkout supplies the test sources, so any future changes to those tests still run. The fixture is never deployed. Both stages must pass; test failures remain failures.

The current check proves process health, owner sessions and logout, company separation, denied cross-tenant mutation, and rejection of retired simulator routes. It does not certify a running production provider or replace the separate Rig bridge and provider-verified release checks.

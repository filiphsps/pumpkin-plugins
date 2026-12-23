# Changelog

## [0.1.2](https://github.com/filiphsps/pumpkin-plugins/compare/config-v0.1.1...config-v0.1.2) (2026-12-23)


### Features

* **tools:** improve shared plugin utility packages ([7a620bf](https://github.com/filiphsps/pumpkin-plugins/commit/7a620bf33c24f535b17574c5ab5290a1402018b2))
* upgrade to Pumpkin 0.3.0, plugin API 0.2.0, and WASI 0.3 ([cdb1ff2](https://github.com/filiphsps/pumpkin-plugins/commit/cdb1ff2d22d3add1a709649a3b499105bd59fce0))

## [0.1.1](https://github.com/filiphsps/pumpkin-plugins/compare/config-v0.1.0...config-v0.1.1) (2026-10-15)


### Features

* **docs:** group site pages by source structure ([2a476f8](https://github.com/filiphsps/pumpkin-plugins/commit/2a476f820f8db2b11379764e8da5c871908fdd3e))

## 0.1.0 (2026-10-15)


### Features

* **actions:** add signing action and generated catalog ([43e941c](https://github.com/filiphsps/pumpkin-plugins/commit/43e941ce09f5f5d3457f87f3cd7ad88bdaea4da4))
* add VS Code extension support ([2ea3984](https://github.com/filiphsps/pumpkin-plugins/commit/2ea39842a917d1cac6ddc149619d54bc5267f8b9))
* **codemod:** add builder update workflow ([3886f50](https://github.com/filiphsps/pumpkin-plugins/commit/3886f50dd085f60fc887b8eed07b9bda6ef7a573))
* **commands:** support positional argument variants ([689de6c](https://github.com/filiphsps/pumpkin-plugins/commit/689de6c52d011449a93ad007409be114e72f7e06))
* **config:** support initial table entries ([80d3f86](https://github.com/filiphsps/pumpkin-plugins/commit/80d3f8646bd68723238066c236f10fd709b67c73))
* **config:** support migrated field values ([b519ebe](https://github.com/filiphsps/pumpkin-plugins/commit/b519ebe84bfa1d2c6685807b44d85a4d3d0860bb))
* **docs:** add generated documentation site ([545c749](https://github.com/filiphsps/pumpkin-plugins/commit/545c74944f65e38fb927fcde588fd17848298cf8))
* **docs:** add grouped responsive navigation ([1fbf8b5](https://github.com/filiphsps/pumpkin-plugins/commit/1fbf8b586393b28132e3eedaf8543429ef9d8544))
* **docs:** add reusable document generation and source discovery ([33cab22](https://github.com/filiphsps/pumpkin-plugins/commit/33cab2216fd60efd9d52611fa885d5a630ea78d6))
* **docs:** collapse generated config files in readmes ([a05d1aa](https://github.com/filiphsps/pumpkin-plugins/commit/a05d1aabdfbd22508deb985b4e20b97a0dde6ad0))
* **docs:** show package licenses in README tables ([3ab78c3](https://github.com/filiphsps/pumpkin-plugins/commit/3ab78c3cf678600c248422afa818c93d7f94b771))
* **docs:** support typed command arguments ([ee0b90f](https://github.com/filiphsps/pumpkin-plugins/commit/ee0b90fe42eb788246dea3cd549d8c53a428842a))
* **docs:** type command handlers by sender ([8edeaf1](https://github.com/filiphsps/pumpkin-plugins/commit/8edeaf1745064558f7badcefe7ed2e0370e17b74))
* **plugin-kit:** centralize plugin lifecycle and updates ([03cf470](https://github.com/filiphsps/pumpkin-plugins/commit/03cf470818b18069830ef6104b04d5e1576b9541))
* **plugin-kit:** support double and player selector arguments ([bfbf5e9](https://github.com/filiphsps/pumpkin-plugins/commit/bfbf5e92957fa2d884778fed05436c1f576c76e0))
* **plugin-kit:** support hierarchical command permissions ([854f5cc](https://github.com/filiphsps/pumpkin-plugins/commit/854f5cc2233559bcaa34b2ecb0a19bec88a9f774))
* **pumpkin-api:** add pinned first-party host API ([88d58ea](https://github.com/filiphsps/pumpkin-plugins/commit/88d58ea26e9d38d3183f50c441486de37c6d665f))
* **runtime:** add standalone Static Hermes package ([f9b24e3](https://github.com/filiphsps/pumpkin-plugins/commit/f9b24e3b5a190a54090a87c6f1141ff075dfaeb0))
* **static-hermes-runtime:** replace legacy scripts with typed CLI ([2545271](https://github.com/filiphsps/pumpkin-plugins/commit/2545271153cc663a62b63a9822b17fe8b24e3dc1))
* **testing:** add workspace coverage reports ([8db42a8](https://github.com/filiphsps/pumpkin-plugins/commit/8db42a870f5bc2526890f3144b80308dc9bab006))
* **tool-publishing:** register remaining public tools ([2884552](https://github.com/filiphsps/pumpkin-plugins/commit/2884552bcc0c60dea8c7b00bd51c082291ed8d33))
* **waypoints:** add shared waypoint HUD and access rules ([54f39f1](https://github.com/filiphsps/pumpkin-plugins/commit/54f39f1d01ce916cffd64b7f6af79c651d77d829))


### Bug Fixes

* **config:** parse full-range TOML integers ([7027d76](https://github.com/filiphsps/pumpkin-plugins/commit/7027d76f1f5adce59e29e62973008eedfcbe914f))
* **config:** validate defaults and isolate config values ([ece475f](https://github.com/filiphsps/pumpkin-plugins/commit/ece475fa28fbeef465d340056c355904858010d4))
* **docs:** avoid regex backtracking in table cells ([a1ff2e4](https://github.com/filiphsps/pumpkin-plugins/commit/a1ff2e4c27710028d7c8f78e8a2825f0e23c7dfa))
* **docs:** contain generated targets and normalize metadata ([d41718d](https://github.com/filiphsps/pumpkin-plugins/commit/d41718d7149e0531b4070471a66a8c985f67a20f))
* incomplete string escaping or encoding ([18cead0](https://github.com/filiphsps/pumpkin-plugins/commit/18cead0dac369a367da770bb022c0d0de603d898))
* **waypoints:** recover native item argument values ([15a31b2](https://github.com/filiphsps/pumpkin-plugins/commit/15a31b2ae86b2f0caac60f5db03fffea42baf141))

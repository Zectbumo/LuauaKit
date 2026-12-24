.POSIX:

# Use the headers and runtime next to the selected wasm2c installation.
# Override WABT on the make command line for a separate install prefix.
WABT = $$(dirname "$$(command -v wasm2c)")/..
CC = cc
CFLAGS = -O2
LUAUA = luau
CMAKE = cmake
EMCMAKE = emcmake
WATPP_SOURCES = macro.luau watpp.cpp cmake/watpp/CMakeLists.txt cmake/watpp/processor.h.in cmake/Luaua.cmake
ECS = examples/ecs
WORLD = $(ECS)/standalone.wat $(ECS)/stores.wat $(SIMULATION)
SHARED = $(ECS)/shared
SIMULATION = $(ECS)/world.wat $(ECS)/kernels.watm $(ECS)/workload.wat
LAYOUTS = examples/layouts
RECORDS = $(LAYOUTS)/records
LIGHTS = $(LAYOUTS)/lights
LIGHT_OUTPUTS = $(LIGHTS).wat $(LIGHTS).js $(LIGHTS).wgsl
MACROS = examples/macros
SUM = $(MACROS)/sum
SUM_INPUTS = $(MACROS)/guards.watm $(SUM).watm
RELOAD = examples/reload
STATE = $(RELOAD)/state.watm
COUNTER = $(RELOAD)/counter.watm
RELOAD_DEMO = $(RELOAD)/v1.wasm $(RELOAD)/v2.wasm $(RELOAD)/reordered.wasm
RELOAD_TESTS = $(RELOAD)/start.wasm $(RELOAD)/active.wasm $(RELOAD)/abi.wasm $(RELOAD)/signature.wasm $(RELOAD)/trap.wasm

all: entity.wasm entity.js entity.wgsl entity.luau layouts macros reload

layouts: $(RECORDS).wasm $(RECORDS).js $(RECORDS).wgsl $(RECORDS).luau $(RECORDS).stores $(RECORDS).state

luaua: entity.luau $(RECORDS).luau

# Start from hand-written factories. This path only needs the Luaua CLI.
from-luaua: $(LIGHT_OUTPUTS)

$(LIGHT_OUTPUTS): $(LIGHTS).luau emit-luaua.sh emit.luau layout.luau
	file=$@; LUAUA="$(LUAUA)" sh emit-luaua.sh "$${file##*.}" $(LIGHTS).luau > $@.tmp && mv $@.tmp $@

check-luaua: from-luaua luaua entity.wat entity.js entity.wgsl $(RECORDS).wat $(RECORDS).js $(RECORDS).wgsl
	sh $(LAYOUTS)/check-luaua.sh "$(LUAUA)"

macros: $(SUM).wasm

reload: $(RELOAD)/state.js $(RELOAD_DEMO) $(RELOAD_TESTS)

ecs: entity.js entity.wgsl entity.luau $(ECS)/ecs.wasm $(SHARED)/world.wasm $(SHARED)/table-pack.wasm

layout.wasm: layout.wat
	wat2wasm layout.wat -o layout.wasm

emit: layout.wasm cli.c host.c host.h buffers.h
	wasm2c -n layout layout.wasm -o generator.c
	$(CC) $(CFLAGS) -I"$(WABT)/include" cli.c host.c generator.c -L"$(WABT)/lib" -lwasm-rt-impl -lm -pthread -o emit

watpp: $(WATPP_SOURCES)
	$(CMAKE) -S cmake/watpp -B build/watpp -DCMAKE_BUILD_TYPE=Release
	$(CMAKE) --build build/watpp --target watpp --config Release
	cp build/watpp/watpp $@.tmp && mv $@.tmp $@

# Emscripten is only required for the browser source explorer.
macros-web: macros
	$(EMCMAKE) $(CMAKE) -S cmake/watpp -B build/watpp-web -DCMAKE_BUILD_TYPE=Release
	$(CMAKE) --build build/watpp-web --target watpp --config Release
	cp build/watpp-web/macro.mjs macro-runtime.js
	cp build/watpp-web/macro.wasm .

entity.wat: emit
	./emit wat > $@.tmp && mv $@.tmp $@

entity.js: emit
	./emit js > $@.tmp && mv $@.tmp $@

entity.wgsl: emit
	./emit wgsl > $@.tmp && mv $@.tmp $@

entity.luau: emit
	./emit luaua > $@.tmp && mv $@.tmp $@

entity.wasm: entity.wat
	wat2wasm entity.wat -o entity.wasm

$(RECORDS).wat: emit $(RECORDS).schema
	./emit wat $(RECORDS).schema > $@.tmp && mv $@.tmp $@

$(RECORDS).js: emit $(RECORDS).schema
	./emit js $(RECORDS).schema > $@.tmp && mv $@.tmp $@

$(RECORDS).wgsl: emit $(RECORDS).schema
	./emit wgsl $(RECORDS).schema > $@.tmp && mv $@.tmp $@

$(RECORDS).luau: emit $(RECORDS).schema
	./emit luaua $(RECORDS).schema > $@.tmp && mv $@.tmp $@

$(RECORDS).stores: emit $(RECORDS).schema
	./emit stores $(RECORDS).schema > $@.tmp && mv $@.tmp $@

$(RECORDS).state: emit $(RECORDS).schema
	./emit state $(RECORDS).schema > $@.tmp && mv $@.tmp $@

$(RECORDS).wasm: $(RECORDS).wat
	wat2wasm $(RECORDS).wat -o $@

$(LAYOUTS)/check.wasm: $(RECORDS).stores $(LAYOUTS)/check.wat
	cat $(RECORDS).stores $(LAYOUTS)/check.wat > $@.tmp
	wat2wasm $@.tmp -o $@
	rm -f $@.tmp

# Separate deterministic targets work with parallel POSIX make and let
# callers regenerate a missing map without rewriting the expanded WAT.
$(SUM).expanded.wat: watpp $(SUM_INPUTS)
	./watpp $(SUM_INPUTS) > $@.tmp && mv $@.tmp $@

$(SUM).map: watpp $(SUM_INPUTS)
	./watpp -m $(SUM_INPUTS) > $@.tmp && mv $@.tmp $@

$(SUM).wasm: $(SUM).expanded.wat $(SUM).map assemble.sh
	sh assemble.sh $(SUM).expanded.wat $(SUM).map $@

# Host-owned memory example and replacement fixtures.
$(STATE): emit $(RELOAD)/state.schema
	./emit state $(RELOAD)/state.schema > $@.tmp && mv $@.tmp $@

$(RELOAD)/state.js: emit $(RELOAD)/state.schema
	./emit js $(RELOAD)/state.schema > $@.tmp && mv $@.tmp $@

$(RELOAD)/reordered.watm: emit $(RELOAD)/reordered.schema
	./emit state $(RELOAD)/reordered.schema > $@.tmp && mv $@.tmp $@

$(RELOAD_DEMO) $(RELOAD_TESTS): watpp $(RELOAD)/build.sh assemble.sh

$(RELOAD)/v1.wasm: $(STATE) $(RELOAD)/v1.watm $(COUNTER)
	sh $(RELOAD)/build.sh $@ $(STATE) $(RELOAD)/v1.watm $(COUNTER)

$(RELOAD)/v2.wasm: $(STATE) $(RELOAD)/v2.watm $(COUNTER)
	sh $(RELOAD)/build.sh $@ $(STATE) $(RELOAD)/v2.watm $(COUNTER)

$(RELOAD)/reordered.wasm: $(RELOAD)/reordered.watm $(RELOAD)/v2.watm $(COUNTER)
	sh $(RELOAD)/build.sh $@ $(RELOAD)/reordered.watm $(RELOAD)/v2.watm $(COUNTER)

$(RELOAD)/start.wasm: $(STATE) $(RELOAD)/v1.watm $(COUNTER) $(RELOAD)/start.wat
	sh $(RELOAD)/build.sh $@ $(STATE) $(RELOAD)/v1.watm $(COUNTER) $(RELOAD)/start.wat

$(RELOAD)/active.wasm: $(STATE) $(RELOAD)/v1.watm $(COUNTER) $(RELOAD)/active.wat
	sh $(RELOAD)/build.sh $@ $(STATE) $(RELOAD)/v1.watm $(COUNTER) $(RELOAD)/active.wat

$(RELOAD)/trap.wasm: $(STATE) $(RELOAD)/v1.watm $(COUNTER) $(RELOAD)/trap.wat
	sh $(RELOAD)/build.sh $@ $(STATE) $(RELOAD)/v1.watm $(COUNTER) $(RELOAD)/trap.wat

$(RELOAD)/abi.wasm: $(STATE) $(RELOAD)/abi.watm $(COUNTER)
	sh $(RELOAD)/build.sh $@ $(STATE) $(RELOAD)/abi.watm $(COUNTER)

$(RELOAD)/signature.wasm: $(STATE) $(RELOAD)/v1.watm $(RELOAD)/signature.watm
	sh $(RELOAD)/build.sh $@ $(STATE) $(RELOAD)/v1.watm $(RELOAD)/signature.watm

check-reload: reload
	for file in $(RELOAD_DEMO) $(RELOAD_TESTS); do wasm-validate "$$file" || exit 1; done
	sh $(RELOAD)/check.sh

check: all $(LAYOUTS)/check.wasm check-reload
	wasm-validate layout.wasm
	wasm-validate entity.wasm
	wasm-validate $(RECORDS).wasm
	wasm-validate $(LAYOUTS)/check.wasm
	wasm-validate $(SUM).wasm
	wasm-interp layout.wasm --run-all-exports
	wasm-interp $(LAYOUTS)/check.wasm
	wasm-interp $(SUM).wasm
	./emit wat | cmp - entity.wat
	./emit js | cmp - entity.js
	./emit wgsl | cmp - entity.wgsl
	./emit luaua | cmp - entity.luau
	cmp entity.js expected.js
	cmp entity.wgsl expected.wgsl
	cmp $(RECORDS).js $(LAYOUTS)/expected.js
	cmp $(RECORDS).wgsl $(LAYOUTS)/expected.wgsl
	sh $(LAYOUTS)/check.sh
	sh $(MACROS)/check.sh

# Optional ECS example.
$(ECS)/stores.wat: emit
	./emit stores > $@.tmp && mv $@.tmp $@

$(SHARED)/table-pack.wasm: watpp $(SHARED)/table-pack.wat $(ECS)/stores.wat
	./watpp $(SHARED)/table-pack.wat $(ECS)/stores.wat > $@.tmp
	wat2wasm $@.tmp -o $@
	rm -f $@.tmp

$(SHARED)/world.wasm: watpp $(SHARED)/import.wat $(ECS)/stores.wat $(SIMULATION)
	./watpp $(SHARED)/import.wat $(ECS)/stores.wat $(SIMULATION) > $@.tmp
	wat2wasm $@.tmp -o $@
	rm -f $@.tmp

$(ECS)/ecs.expanded.wat: watpp $(WORLD)
	./watpp $(WORLD) > $@.tmp && mv $@.tmp $@

$(ECS)/ecs.map: watpp $(WORLD)
	./watpp -m $(WORLD) > $@.tmp && mv $@.tmp $@

$(ECS)/check.expanded.wat: watpp $(WORLD) $(ECS)/check.wat
	./watpp $(WORLD) $(ECS)/check.wat > $@.tmp && mv $@.tmp $@

$(ECS)/check.map: watpp $(WORLD) $(ECS)/check.wat
	./watpp -m $(WORLD) $(ECS)/check.wat > $@.tmp && mv $@.tmp $@

$(ECS)/ecs.wasm: $(ECS)/ecs.expanded.wat $(ECS)/ecs.map assemble.sh
	sh assemble.sh $(ECS)/ecs.expanded.wat $(ECS)/ecs.map $@

$(ECS)/check.wasm: $(ECS)/check.expanded.wat $(ECS)/check.map assemble.sh
	sh assemble.sh $(ECS)/check.expanded.wat $(ECS)/check.map $@

check-ecs: ecs $(ECS)/check.wasm
	wasm-validate $(SHARED)/world.wasm
	wasm-validate $(SHARED)/table-pack.wasm
	wasm-validate $(ECS)/ecs.wasm
	wasm-validate $(ECS)/check.wasm
	wasm-interp $(ECS)/check.wasm
	./emit stores | cmp - $(ECS)/stores.wat
	./watpp $(WORLD) | cmp - $(ECS)/ecs.expanded.wat
	./watpp -m $(WORLD) | cmp - $(ECS)/ecs.map

clean:
	rm -f $(SHARED)/world.wasm $(SHARED)/world.wasm.tmp
	rm -f $(SHARED)/table-pack.wasm $(SHARED)/table-pack.wasm.tmp
	rm -f $(STATE) $(RELOAD)/state.js $(RELOAD)/reordered.watm $(RELOAD_DEMO) $(RELOAD_TESTS)
	rm -f $(STATE).tmp $(RELOAD)/state.js.tmp $(RELOAD)/reordered.watm.tmp
	for file in $(RELOAD_DEMO) $(RELOAD_TESTS); do rm -f "$$file.tmp" "$$file.err.tmp" "$$file.wat.tmp" "$$file.map.tmp"; done
	rm -f layout.wasm generator.c generator.h emit entity.wat entity.wasm entity.js entity.wgsl
	rm -f macro.wasm macro-runtime.js macro-gen.c macro-gen.h watpp watpp.tmp
	rm -f $(SUM).expanded.wat $(SUM).map $(SUM).wasm
	rm -f $(SUM).expanded.wat.tmp $(SUM).map.tmp $(SUM).wasm.tmp $(SUM).wasm.err.tmp
	rm -f $(ECS)/ecs.expanded.wat $(ECS)/ecs.map $(ECS)/check.expanded.wat $(ECS)/check.map
	rm -f $(ECS)/ecs.expanded.wat.tmp $(ECS)/ecs.map.tmp $(ECS)/check.expanded.wat.tmp $(ECS)/check.map.tmp
	rm -f $(ECS)/ecs.wasm.err.tmp $(ECS)/check.wasm.err.tmp
	rm -f entity.wat.tmp entity.js.tmp entity.wgsl.tmp
	rm -f entity.luau entity.luau.tmp $(RECORDS).luau $(RECORDS).luau.tmp
	rm -f $(LIGHT_OUTPUTS) $(LIGHTS).wat.tmp $(LIGHTS).js.tmp $(LIGHTS).wgsl.tmp
	rm -f $(ECS)/stores.wat $(ECS)/ecs.wasm $(ECS)/check.wasm
	rm -f $(ECS)/stores.wat.tmp $(ECS)/ecs.wasm.tmp $(ECS)/check.wasm.tmp
	rm -f $(RECORDS).wat $(RECORDS).wasm $(RECORDS).js $(RECORDS).wgsl $(RECORDS).stores
	rm -f $(RECORDS).wat.tmp $(RECORDS).js.tmp $(RECORDS).wgsl.tmp $(RECORDS).stores.tmp
	rm -f $(RECORDS).state $(RECORDS).state.tmp
	rm -f $(LAYOUTS)/check.wasm $(LAYOUTS)/check.wasm.tmp

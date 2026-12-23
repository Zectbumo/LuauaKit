# Explore packed record arrays with ordinary field access

Applications processing many small records often have to choose between clear field access and compact binary storage. For example, a simulation might update position and health each step and occasionally export a complete snapshot. Tables and classes require a packing pass. Buffers require explicit offsets or an accessor layer. A host can implement views with userdata, but that introduces binding work and potentially a view allocation per element.

Would maintainers be interested in exploring a runtime schema and fixed-size array library? An upstream example would look like this.

```lua
local Item = record.define({{"health", "f32"}, {"id", "u32"}})
local items = Item.create(10000)
local function heal(item)
  item.health += 10
end
heal(items[1])
```

A schema would fix the field types, offsets and stride. Indexing would produce a lightweight reference keeping its owner alive. Reads and writes would validate against the runtime schema even when no types are available. The language grammar and existing buffer behavior could remain unchanged.

A preliminary x64 experiment in a zero-based fork measured about 320 KB for 10,000 four-field rows, versus 1.92 MB for tables and 1.20 MB for classes. A buffer was slightly smaller than records. The compiled simulation took 103 µs with records and 85.6 µs with explicit buffers. Interpreted records also lost to tables on several operations. The strongest gains came from avoiding separate object storage and per-field export.

The prototype uses scarce VM tag space, increases native code size and leaves questions about static modeling and row lifetimes. Before pursuing an RFC, would a comparison with generated buffer accessors and reusable views be more valuable? What improvements over buffers and what non-record regression budget would justify considering VM changes?

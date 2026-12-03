defmodule CodegraphElixir.MemberTest do
  use ExUnit.Case, async: true

  import CodegraphElixir.Test.Harness
  alias CodegraphElixir.Model
  alias CodegraphElixir.Model.{Edge, Entity, Key, Writer}

  @moduledoc """
  MM-6 (docs/model-metamodel.md): an `invocation`, `access` or `reference`
  edge to a stub names the member its site writes, spelled `name/arity` —
  `:ets.lookup(t, k)` is `lookup/2`. A stub has no members, so before this a
  read and a write of one ETS table were the same edge to `<otp>/ets`.
  """

  setup_all do
    result = extract_fixture()
    %{model: result.model, output: Writer.encode_to_string(result.model)}
  end

  defp at(model, kind, to, file, line) do
    Enum.filter(model.edges, fn edge ->
      edge.kind == kind and Key.render(edge.to) == to and elem(edge.anchor, 0) == file and
        elem(edge.anchor, 1) == line
    end)
  end

  defp member_at(model, kind, to, file, line) do
    assert [edge] = at(model, kind, to, file, line)
    edge.member
  end

  test "a read and a write of one ETS table are told apart by the member", %{model: model} do
    stock = "lib/acme_order/stock.ex"
    assert member_at(model, "invocation", "ex:<otp>/ets", stock, 14) == "lookup/2"
    assert member_at(model, "invocation", "ex:<otp>/ets", stock, 24) == "new/2"
    assert member_at(model, "invocation", "ex:<otp>/ets", stock, 30) == "update_counter/4"
    assert member_at(model, "invocation", "ex:<otp>/ets", stock, 38) == "delete/2"
  end

  test "a remote call names name/arity as the site calls it; a pipe adds its left side", %{model: model} do
    order = "lib/acme_order/order.ex"
    # `opts |> Keyword.get(:lines, []) |> Enum.take(@max_lines)`, then `Enum.map` / `Enum.reduce` in a pipe.
    assert member_at(model, "invocation", "ex:<otp>/Keyword", order, 15) == "get/3"
    assert member_at(model, "invocation", "ex:<otp>/Enum", order, 15) == "take/2"
    assert member_at(model, "invocation", "ex:<otp>/Keyword", order, 16) == "get/3"
    assert member_at(model, "invocation", "ex:<otp>/Enum", order, 23) == "map/2"
    assert member_at(model, "invocation", "ex:<otp>/Enum", order, 24) == "reduce/3"
    # A macro of a stub module is a remote call like a function: `Logger.info/1`.
    assert member_at(model, "invocation", "ex:<otp>/Logger", "lib/acme_order/notifier.ex", 20) == "info/1"
  end

  test "a capture is a reference naming the captured name/arity", %{model: model} do
    assert member_at(model, "reference", "ex:<otp>/Atom", "lib/acme_order/two_modules.ex", 8) == "to_string/1"
  end

  test "a local call the import of a stub provides names it too", %{model: model} do
    assert member_at(model, "invocation", "ex:<otp>/Config", "config/config.exs", 3) == "config/3"
    assert member_at(model, "invocation", "ex:<otp>/Config", "config/config.exs", 5) == "config/2"
  end

  test "`use M` is the invocation of `__using__/1`", %{model: model} do
    assert member_at(model, "invocation", "ex:<otp>/GenServer", "lib/acme_order/stock.ex", 3) == "__using__/1"

    assert member_at(model, "invocation", "ex:<deps>/Ecto%2ERepo", "lib/acme_order/repo.ex", 2) ==
             "__using__/1"
  end

  test "a remote type in a typespec is a reference naming the type's name/arity", %{model: model} do
    assert member_at(model, "reference", "ex:<otp>/String", "lib/acme_order/money.ex", 7) == "t/0"
    assert member_at(model, "reference", "ex:<otp>/String", "lib/acme_order/reporting.ex", 4) == "t/0"
  end

  test "a field of a stub struct is an access naming the field: read in a pattern, written in an update",
       %{model: model} do
    line = "lib/acme_order/schema/line.ex"
    changeset = "ex:<deps>/Ecto%2EChangeset"

    assert [read] = at(model, "access", changeset, line, 26)
    assert {read.member, read.is_read, read.is_write, read.provenance} == {"valid?", true, false, "declared"}

    assert [write] = at(model, "access", changeset, line, 27)

    assert {write.member, write.is_read, write.is_write, write.provenance} ==
             {"errors", false, true, "declared"}

    # The struct itself is still a reference to the stub module, naming nothing.
    assert Enum.map(at(model, "reference", changeset, line, 26), & &1.member) == [nil]
  end

  test "a module written as a value names no member", %{model: model} do
    assert member_at(model, "reference", "ex:<otp>/Registry", "lib/acme_order/application.ex", 10) == nil
  end

  test "never on an edge to a corpus entity, never on a kind other than the three", %{model: model} do
    stub? = MapSet.new(for e <- model.entities, e.is_stub == true, do: Key.index(e.key))

    for edge <- model.edges, edge.member != nil do
      assert MapSet.member?(stub?, Key.index(edge.to)),
             "member on an edge to a corpus entity: #{inspect(edge)}"

      assert edge.kind in ["invocation", "access", "reference"], "member on #{edge.kind}"
    end
  end

  # `member` arrived in 1.1.0 (MM-6); a later contract keeps it (1.4.0: directories).
  test "the record writes `member` right after `p` and the header says 1.1.0 or later", %{output: output} do
    [header | _] = String.split(output, "\n")
    assert Version.compare(JSON.decode!(header)["schemaVersion"], "1.1.0") in [:eq, :gt]
    assert output =~ ~r/\{"t":"x","k":\d+,"f":\d+,"o":\d+,"p":\d+,"member":"lookup\/2","anchor":\[/
  end

  test "edges that tie on everything else sort by member, the absent one first" do
    file = Key.module("a.ex")
    owner = %Key{module: "a.ex", symbol: "A"}
    stub_file = Key.module("<otp>")
    ets = %Key{module: "<otp>", symbol: "ets"}

    edge = fn member ->
      %Edge{
        kind: "invocation",
        from: owner,
        to: ets,
        provenance: "declared",
        anchor: {"a.ex", 3, 3},
        member: member
      }
    end

    model = %Model{
      lang: "ex",
      extractor: [{"name", "t"}],
      root: ".",
      entities: [
        %Entity{key: file, kind: "file", traits: ["TNamed"], name: "a.ex"},
        %Entity{key: owner, kind: "module", traits: ["TNamed"], name: "A", parent: file},
        %Entity{key: stub_file, kind: "file", traits: ["TNamed"], name: "<otp>", is_stub: true},
        %Entity{key: ets, kind: "module", traits: ["TNamed"], name: "ets", is_stub: true, parent: stub_file}
      ],
      # "Z" (U+005A) sorts before "a" (U+0061) by code unit, whatever the producer's order.
      edges: [edge.("lookup/2"), edge.("Z/0"), edge.(nil), edge.("delete/2")]
    }

    members =
      model
      |> Writer.encode_to_string()
      |> String.split("\n", trim: true)
      |> Enum.map(&JSON.decode!/1)
      |> Enum.filter(&(&1["t"] == "x"))
      |> Enum.map(& &1["member"])

    assert members == [nil, "Z/0", "delete/2", "lookup/2"]
  end
end

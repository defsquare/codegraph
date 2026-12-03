defmodule CodegraphElixir.DirectoriesTest do
  use ExUnit.Case, async: true

  import CodegraphElixir.Test.Harness
  alias CodegraphElixir.{CLI, Extraction, Options, Progress}
  alias CodegraphElixir.Model
  alias CodegraphElixir.Model.{Entity, Key, Writer}

  @moduledoc """
  MM-10 (PLAN.md §28.1, contract 1.4.0): every directory between the model
  root and a corpus file is a `directory` module keyed `(<path>, "", "dir")`,
  the parent of the files and directories written in it. The root is none;
  stubs and `deps/` stay flat. Read off the corpus paths, never off a name.
  """

  @corpus %{
    "mix.exs" => "defmodule M.MixProject do\n  use Mix.Project\nend\n",
    "lib/app.ex" => "defmodule App do\n  def f(x), do: Enum.map(x, & &1)\nend\n",
    "lib/app/deep/inner/x.ex" => "defmodule App.X do\n  def g, do: App.f([])\nend\n",
    "lib/odd#dir/y.ex" => "defmodule App.Y do\nend\n",
    "deps/foo/lib/foo.ex" => "defmodule Foo do\n  def h, do: 1\nend\n",
    "_build/dev/lib/z.ex" => "defmodule Z do\nend\n",
    "apps/a/lib/a.ex" => "defmodule A do\nend\n",
    "apps/b/lib/b.ex" => "defmodule B do\nend\n"
  }

  setup_all do
    scratch = Path.join(System.tmp_dir!(), "codegraph-ex-directories-#{System.unique_integer([:positive])}")

    for {rel, source} <- @corpus do
      path = Path.join(scratch, rel)
      File.mkdir_p!(Path.dirname(path))
      File.write!(path, source)
    end

    on_exit(fn -> File.rm_rf!(scratch) end)
    %{scratch: scratch}
  end

  defp extract(scratch, args) do
    {:ok, options} = Options.parse(args ++ ["--progress", "none"], scratch)
    Extraction.run(options, Progress.silent(), CLI.version(), scratch).model
  end

  defp directories(model) do
    for %Entity{kind: "directory"} = e <- model.entities, into: %{}, do: {Key.render(e.key), e}
  end

  defp render(nil), do: nil
  defp render(key), do: Key.render(key)

  test "one directory per directory between the root and a corpus file, the root and skipped trees none", %{
    scratch: scratch
  } do
    model = extract(scratch, ["--src", "."])

    assert directories(model) |> Map.keys() |> Enum.sort() ==
             Enum.sort([
               "ex:apps#dir",
               "ex:apps%2Fa#dir",
               "ex:apps%2Fa%2Flib#dir",
               "ex:apps%2Fb#dir",
               "ex:apps%2Fb%2Flib#dir",
               "ex:lib#dir",
               "ex:lib%2Fapp#dir",
               "ex:lib%2Fapp%2Fdeep#dir",
               "ex:lib%2Fapp%2Fdeep%2Finner#dir",
               "ex:lib%2Fodd%23dir#dir"
             ])
  end

  test "a directory is a module named by its path, defined in one row ending with `/`, with no line", %{
    scratch: scratch
  } do
    dirs = directories(extract(scratch, ["--src", "."]))

    inner = dirs["ex:lib%2Fapp%2Fdeep%2Finner#dir"]
    assert inner.key == %Key{module: "lib%2Fapp%2Fdeep%2Finner", symbol: "", d: "dir"}
    assert inner.name == "lib/app/deep/inner"
    assert inner.traits == ["TNamed", "TModule", "TWithChildren", "TChildOf"]
    assert inner.defined_in == ["lib/app/deep/inner/"]
    assert inner.is_stub == false
    assert render(inner.parent) == "ex:lib%2Fapp%2Fdeep#dir"
    assert inner.anchor == nil and inner.metrics == nil and inner.comments == nil

    # Directly under the root: no parent, no TChildOf.
    lib = dirs["ex:lib#dir"]
    assert lib.traits == ["TNamed", "TModule", "TWithChildren"]
    assert lib.parent == nil
    assert lib.defined_in == ["lib/"]

    # A directory holding only directories is one all the same, a child of the one above.
    assert render(dirs["ex:lib%2Fapp#dir"].parent) == "ex:lib#dir"
    assert render(dirs["ex:lib%2Fapp%2Fdeep#dir"].parent) == "ex:lib%2Fapp#dir"

    # Escaped as a file module's path is; the name is the path as written.
    odd = dirs["ex:lib%2Fodd%23dir#dir"]
    assert odd.name == "lib/odd#dir" and odd.defined_in == ["lib/odd#dir/"]
  end

  test "a corpus file's module is its directory's child; a file at the root and the stubs stay flat", %{
    scratch: scratch
  } do
    model = extract(scratch, ["--src", "."])

    x = find(model, "ex:lib%2Fapp%2Fdeep%2Finner%2Fx.ex")
    assert render(x.parent) == "ex:lib%2Fapp%2Fdeep%2Finner#dir"
    # TChildOf right after TWithChildren, as on a `defmodule`.
    assert x.traits == ["TNamed", "TModule", "TWithChildren", "TChildOf", "TSourceAnchor", "TMetrics"]
    assert render(find(model, "ex:lib%2Fapp.ex").parent) == "ex:lib#dir"
    assert render(find(model, "ex:lib%2Fodd%23dir%2Fy.ex").parent) == "ex:lib%2Fodd%23dir#dir"

    mix = find(model, "ex:mix.exs")
    assert mix.parent == nil
    refute "TChildOf" in mix.traits

    # The reserved stub modules are files too, and flat.
    otp = find(model, "ex:<otp>")
    assert otp.kind == "file" and otp.is_stub == true and otp.parent == nil
    refute "TChildOf" in otp.traits

    # What is written in a file keeps the file as its parent, and no key moved.
    assert render(find(model, "ex:lib%2Fapp%2Fdeep%2Finner%2Fx.ex/App%2EX").parent) ==
             "ex:lib%2Fapp%2Fdeep%2Finner%2Fx.ex"

    # Every non-directory entity's parent is never a directory unless it is a file.
    for e <- model.entities, e.parent != nil, e.parent.d == "dir" do
      assert e.kind in ["file", "directory"], Key.render(e.key)
    end
  end

  test "the root is the common root of the `--src` roots: the directories between it and each file", %{
    scratch: scratch
  } do
    model = extract(scratch, ["--src", "apps/a/lib", "--src", "apps/b/lib"])

    # Root `apps`: the file keys are `a/lib/a.ex`, `b/lib/b.ex`, as they always were.
    assert find(model, "ex:a%2Flib%2Fa.ex").parent == %Key{module: "a%2Flib", symbol: "", d: "dir"}

    assert directories(model) |> Map.keys() |> Enum.sort() ==
             ["ex:a#dir", "ex:a%2Flib#dir", "ex:b#dir", "ex:b%2Flib#dir"]

    # One root: the files directly in it have no directory at all.
    single = extract(scratch, ["--src", "lib"])
    assert find(single, "ex:app.ex").parent == nil

    assert directories(single) |> Map.keys() |> Enum.sort() ==
             ["ex:app#dir", "ex:app%2Fdeep#dir", "ex:app%2Fdeep%2Finner#dir", "ex:odd%23dir#dir"]
  end

  test "`--deps` reads exports only: nothing below it is corpus, so no directory", %{scratch: scratch} do
    model = extract(scratch, ["--src", ".", "--deps", "deps"])
    assert Map.has_key?(directories(model), "ex:lib#dir")
    refute Enum.any?(Map.values(directories(model)), &String.starts_with?(&1.name, "deps"))
    refute Enum.any?(Map.values(directories(model)), &String.starts_with?(&1.name, "_build"))
    # The stubs a dependency stands for stay below `<deps>`, flat.
    for e <- model.entities, e.is_stub, do: assert(e.parent == nil or e.parent.d == nil)
  end

  test "the header says 1.4.0 and a directory names itself on the wire", %{scratch: scratch} do
    lines =
      extract(scratch, ["--src", "."])
      |> Writer.encode_to_string()
      |> String.split("\n", trim: true)
      |> Enum.map(&JSON.decode!/1)

    assert hd(lines)["schemaVersion"] == "1.4.0"
    files = for %{"t" => "f", "i" => i, "path" => path} <- lines, into: %{}, do: {i, path}
    entities = Enum.filter(lines, &(&1["t"] == "e"))

    lib = Enum.find(entities, &(&1["s"] == "lib" and &1["d"] == "dir"))
    assert lib["m"] == lib["i"]
    assert Enum.map(lib["definedIn"], &files[&1]) == ["lib/"]
    refute Map.has_key?(lib, "anchor")
  end

  # Contract 1.4.0: a module names itself whatever its disambiguator; any other
  # record's `m` is the UNdisambiguated module of its path — so a directory
  # `<deps>` and the reserved stub module `<deps>` are two modules, and the
  # stubs below `<deps>` are filed under the stub, never under the directory.
  test "the writer files a record under the undisambiguated module of its path" do
    stub = %Entity{
      key: Key.module("<deps>"),
      kind: "file",
      traits: ["TNamed", "TModule", "TWithChildren"],
      name: "<deps>",
      is_stub: true,
      defined_in: []
    }

    directory = %Entity{
      key: %Key{module: "<deps>", symbol: "", d: "dir"},
      kind: "directory",
      traits: ["TNamed", "TModule", "TWithChildren"],
      name: "<deps>",
      is_stub: false,
      defined_in: ["<deps>/"]
    }

    member = %Entity{
      key: %Key{module: "<deps>", symbol: "Foo"},
      kind: "module",
      traits: ["TNamed", "TType", "TChildOf"],
      name: "Foo",
      is_stub: true,
      parent: Key.module("<deps>")
    }

    lines =
      %Model{root: ".", entities: [member, directory, stub]}
      |> Writer.encode_to_string()
      |> String.split("\n", trim: true)
      |> Enum.map(&JSON.decode!/1)
      |> Enum.filter(&(&1["t"] == "e"))

    assert [
             %{"i" => 0, "m" => 0, "s" => "<deps>"} = s,
             %{"i" => 1, "m" => 1, "s" => "<deps>", "d" => "dir"},
             %{"i" => 2, "m" => 0, "s" => "Foo", "parent" => 0}
           ] = lines

    refute Map.has_key?(s, "d")
  end
end

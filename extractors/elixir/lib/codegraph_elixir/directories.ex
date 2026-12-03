defmodule CodegraphElixir.Directories do
  @moduledoc """
  MM-10 (PLAN.md §28.1): every directory between the model root and a corpus
  file is a `directory` module, the ones holding only directories included;
  the root is none. A corpus file's module becomes its directory's child.
  Read off the corpus files' root-relative paths alone — the paths their file
  entities are already keyed by — so a stub, the reserved `<otp>`/`<deps>`,
  and anything `--deps` reads (exports only, never an entity) stay flat.
  """

  alias CodegraphElixir.Ids
  alias CodegraphElixir.Model.{Entity, Key}

  @doc "The entities with the directories of `rels` added and each corpus file parented."
  def add(entities, rels) do
    parent_of = Map.new(rels, fn rel -> {Key.index(Ids.file_key(rel)), rel |> ancestors() |> List.last()} end)

    files =
      Enum.map(entities, fn
        %Entity{kind: "file", is_stub: false} = entity ->
          case Map.get(parent_of, Key.index(entity.key)) do
            nil ->
              entity

            directory ->
              %Entity{entity | parent: Ids.directory_key(directory), traits: child_of(entity.traits)}
          end

        entity ->
          entity
      end)

    directories =
      rels
      |> Enum.flat_map(&ancestors/1)
      |> Enum.uniq()
      |> Enum.map(&directory/1)

    files ++ directories
  end

  # `lib/a/b.ex` → `["lib", "lib/a"]`: every directory between the root and the file.
  defp ancestors(rel) do
    segments = rel |> String.split("/") |> Enum.drop(-1)
    for depth <- 1..length(segments)//1, do: segments |> Enum.take(depth) |> Enum.join("/")
  end

  defp directory(path) do
    above = path |> ancestors() |> List.last()

    %Entity{
      key: Ids.directory_key(path),
      kind: "directory",
      traits: ["TNamed", "TModule", "TWithChildren"] ++ if(above == nil, do: [], else: ["TChildOf"]),
      name: path,
      is_stub: false,
      parent: above && Ids.directory_key(above),
      defined_in: [path <> "/"]
    }
  end

  # TChildOf right after TWithChildren, where a `defmodule` carries it.
  defp child_of(traits) do
    Enum.flat_map(traits, fn
      "TWithChildren" -> ["TWithChildren", "TChildOf"]
      trait -> [trait]
    end)
  end
end

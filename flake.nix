{
  description = "mei development shell";

  inputs.dotfiles.url = "github:shana0440/dotfiles";

  outputs = { dotfiles, ... }: {
    devShells = builtins.mapAttrs (system: packages:
      let
        pkgs = dotfiles.inputs.nixpkgs.legacyPackages.${system};
      in {
        default = pkgs.mkShell {
          packages = [
            pkgs.nodejs_24
            pkgs.git
            packages.pi-bolt
          ];
        };
      }
    ) dotfiles.packages;
  };
}

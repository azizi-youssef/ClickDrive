-- Phase 8 : durcissement en profondeur des chemins de fichiers des contrats.
-- Le serveur fabrique lui-même ces chemins (agence / réservation / contrat / nom fixe) et la fonction de transition vérifie déjà leur dossier ;
-- cette contrainte refuse en plus, directement dans la table, tout chemin qui sortirait de ce schéma (« .. », antislash, caractères inattendus).

ALTER TABLE public.contracts
    ADD CONSTRAINT chk_contracts_generated_path_safe
    CHECK (generated_file_path IS NULL OR (generated_file_path ~ '^[A-Za-z0-9_./-]{1,255}$' AND generated_file_path !~ '(^|/)\.\.?(/|$)' AND generated_file_path !~ '//')),
    ADD CONSTRAINT chk_contracts_signed_path_safe
    CHECK (signed_file_path IS NULL OR (signed_file_path ~ '^[A-Za-z0-9_./-]{1,255}$' AND signed_file_path !~ '(^|/)\.\.?(/|$)' AND signed_file_path !~ '//'));

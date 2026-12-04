-- Nouveau rôle : responsable administratif et financier (RAF) d'un magasin.
-- Seul dans sa migration : une valeur d'énumération ajoutée ne peut pas servir dans la même transaction.
ALTER TYPE "Role" ADD VALUE 'RAF';

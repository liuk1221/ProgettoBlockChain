import fs from "node:fs";
import { network } from "hardhat";

async function main() {
  //Coddetto con hardhat
  const { ethers, networkName } = await network.connect();
  console.log(`Deploying SubscriptionManager to ${networkName}...`);

  //Da DOC di hardhat https://hardhat.org/docs/guides/deployment/using-scripts
  const mgr = await ethers.deployContract("SubscriptionManager");
  await mgr.waitForDeployment();
  const address = await mgr.getAddress();

  //Leggo l'ABI generato e lo carico nella variabile
  const artifact = JSON.parse(
    fs.readFileSync("./artifacts/contracts/SubscriptionManager.sol/SubscriptionManager.json", "utf8")
  );
  //Leggo il chainID dal metodo getNetwork
  const chainId = Number((await ethers.provider.getNetwork()).chainId);

  //Creo il file deployment.json, lo utilizzo poi nel frontend e nel bot per la configurazione.
  fs.writeFileSync(
    "./deployment.json",
    JSON.stringify({ chainId, address, abi: artifact.abi }, null, 2)
  );

  //LOG dei risultati
  console.log("Deployed SubscriptionManager to:", address);
  console.log("Wrote deployment.json");
}

//Prende gli errori che vengono eventualmente sollevati e li stampa a console
main().catch((e) => {
  console.error(e);
  process.exit(1);
});

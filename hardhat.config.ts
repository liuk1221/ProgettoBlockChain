import hardhatToolboxMochaEthersPlugin from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import { configVariable, defineConfig } from "hardhat/config";

const BLOCK_INTERVAL_MS = 4000; // 4secondi di mining, il timing serve per intervallare il mining dei blocchi.

export default defineConfig({
  plugins: [hardhatToolboxMochaEthersPlugin],
  solidity: {
    profiles: {
      default: {
        version: "0.8.28", //Ho compilato con la 8.28 di def, anche se il contratto l'ho scritto con 8.20
      },
      production: {
        version: "0.8.28",
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
        },
      },
    },
  },
  networks: {
    default: {
      type: "edr-simulated",
      chainType: "l1",
      mining: {
        // auto=true => le tx minano subito e in più vengono minati blocchi periodici
        auto: true,
        interval: BLOCK_INTERVAL_MS,
      },
    },

    hardhatMainnet: {
      type: "edr-simulated",
      chainType: "l1",
      mining: {
        auto: true,
        interval: BLOCK_INTERVAL_MS,
      },
    },

    hardhatOp: {
      type: "edr-simulated",
      chainType: "op",
      mining: {
        auto: true,
        interval: BLOCK_INTERVAL_MS,
      },
    },

    sepolia: {
      type: "http",
      chainType: "l1",
      url: configVariable("SEPOLIA_RPC_URL"),
      accounts: [configVariable("SEPOLIA_PRIVATE_KEY")],
    },
  },
});
